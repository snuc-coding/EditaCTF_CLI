// Browser client for CTFd. The UI is served from the same origin as CTFd, so the
// session cookie is sent automatically and no CORS or tokens are involved.
import type { ChallengeMeta, LeaderboardRow, TeamsRow } from "@/app/types"

export type ChallengeDetail = {
  name: string
  category: string
  points: number
  description: string
  connectionInfo: string | null
  files: string[]
  hints: { id: number; cost: number; content: string | null }[]
}

export class CtfdError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

function tagValues(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  return tags.map((t: any) => String(typeof t === "string" ? t : (t?.value ?? "")))
}

function tagged(tags: string[], prefix: string): string | undefined {
  return tags.find((t) => t.startsWith(prefix))?.slice(prefix.length)
}

export function createCtfd(options: { base?: string; fetch?: FetchLike } = {}) {
  const base = options.base ?? ""
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init))

  async function request(path: string, init: RequestInit = {}): Promise<any> {
    // CTFd answers 403 instead of redirecting to /login only for JSON requests.
    const headers = { Accept: "application/json", "Content-Type": "application/json", ...(init.headers as object) }
    const res = await doFetch(`${base}/api/v1${path}`, { credentials: "same-origin", ...init, headers })
    const body = await res.json().catch(() => null)
    if (!res.ok || !body || body.success === false) {
      const fallback =
        res.status === 403 || res.status === 401
          ? "not allowed. You may need to log in or join a team."
          : res.status === 429
            ? "too many requests. Wait a moment and retry."
            : `request failed (HTTP ${res.status})`
      throw new CtfdError(res.status, fallback)
    }
    return body
  }

  async function nonce(): Promise<string> {
    const res = await doFetch(`${base}/login`, { credentials: "same-origin" })
    const match = /['"]csrfNonce['"]:\s*['"]([0-9a-f]+)/.exec(await res.text())
    if (!match) throw new CtfdError(res.status, "could not obtain a CSRF token from CTFd")
    return match[1]
  }

  async function listChallenges(): Promise<ChallengeMeta[]> {
    const { data } = await request("/challenges")
    const seen = new Set<string>()
    return (data as any[])
      .map((c) => {
        const tags = tagValues(c.tags)
        // The slug is used in paths and commands; fall back to the numeric id.
        let id = tagged(tags, "slug:") ?? ""
        if (!/^[a-z0-9-]+$/.test(id) || seen.has(id)) id = String(c.id)
        seen.add(id)
        return {
          id,
          ctfdId: Number(c.id),
          name: String(c.name),
          category: String(c.category || "misc").replace(/\//g, "-"),
          points: Number(c.value ?? 0),
          difficulty: tagged(tags, "difficulty:") ?? "-",
          daily: tags.includes("daily"),
          solved: Boolean(c.solved_by_me),
        }
      })
      .sort((a, b) => a.category.localeCompare(b.category) || a.points - b.points)
  }

  async function getChallenge(ctfdId: number): Promise<ChallengeDetail> {
    const { data } = await request(`/challenges/${ctfdId}`)
    return {
      name: String(data.name),
      category: String(data.category ?? ""),
      points: Number(data.value ?? 0),
      description: String(data.description ?? ""),
      connectionInfo: data.connection_info || null,
      files: Array.isArray(data.files) ? data.files.map(String) : [],
      hints: (data.hints ?? []).map((h: any) => ({
        id: Number(h.id),
        cost: Number(h.cost ?? 0),
        content: typeof h.content === "string" ? h.content : null,
      })),
    }
  }

  // Hint content is only returned once unlocked, even for free hints.
  async function readHint(hintId: number): Promise<string | null> {
    const { data } = await request(`/hints/${hintId}`)
    return typeof data.content === "string" ? data.content : null
  }

  async function unlockHint(hintId: number): Promise<void> {
    const token = await nonce()
    await request("/unlocks", {
      method: "POST",
      headers: { "CSRF-Token": token },
      body: JSON.stringify({ target: hintId, type: "hints" }),
    })
  }

  async function leaderboard(): Promise<LeaderboardRow[]> {
    const { data } = await request("/scoreboard")
    return (data as any[]).map((r) => ({ rank: Number(r.pos), team: String(r.name), score: Number(r.score ?? 0) }))
  }

  async function teams(): Promise<TeamsRow[]> {
    const rows: any[] = []
    for (let page: number | null = 1; page; ) {
      const body: any = await request(`/teams?page=${page}`)
      rows.push(...body.data)
      page = body.meta?.pagination?.next ?? null
    }
    // Scores may be hidden by CTFd's visibility settings; list teams regardless.
    const scores = await leaderboard().catch(() => null)
    const byName = new Map((scores ?? []).map((r) => [r.team, r.score]))
    return rows
      .map((t) => ({ name: String(t.name), score: scores ? (byName.get(String(t.name)) ?? 0) : null }))
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.name.localeCompare(b.name))
  }

  return { listChallenges, getChallenge, readHint, unlockHint, leaderboard, teams }
}

export type Ctfd = ReturnType<typeof createCtfd>
