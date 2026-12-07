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

export type User = { id: number; name: string; email: string; teamId: number | null }

export type Account = {
  user: User
  team: { name: string; score: number | null; members: string[]; solvedIds: number[] } | null
  userSolvedIds: number[]
}

export type Announcement = { id: number; title: string; content: string; date: string }

// How the organiser asked for it to be delivered. CTFd does not store this: only the
// live event carries it, never the notification list.
export type Delivery = { type: "toast" | "alert" | "background"; sound: boolean }

export type Attempt = { status: string; message: string }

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

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#34;": '"', "&#39;": "'" }

// CTFd's auth and team forms report problems only as alerts in the returned page.
function formErrors(html: string): string[] {
  return [...html.matchAll(/class="alert alert-danger[^"]*"[^>]*>([\s\S]*?)<\/div>/g)]
    .map((m) =>
      m[1]
        .replace(/<button[\s\S]*?<\/button>/g, "")
        .replace(/<[^>]*>/g, "")
        .replace(/&(amp|lt|gt|quot|#34|#39);/g, (e) => ENTITIES[e])
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
}

// Why CTFd turned a request away, when its HTML answer says more than the status does.
function refusal(res: Response, text: string): string | undefined {
  if (res.url?.includes("/reset_password")) return "you must change your password first: open /login in your browser"
  return /(?:You have|Your team has) been banned[^<"]*/.exec(text)?.[0]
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
    const text = await res.text()
    let body: any = null
    try {
      body = JSON.parse(text)
    } catch {} // an HTML page
    if (!res.ok || !body || body.success === false) {
      const fallback =
        res.status === 403 || res.status === 401
          ? "not allowed. You may need to log in or join a team."
          : res.status === 429
            ? "too many requests. Wait a moment and retry."
            : `request failed (HTTP ${res.status})`
      // Validation errors look like { errors: { name: ["..."] } }.
      const detail = Object.values(body?.errors ?? {})
        .flat()
        .join(" ")
      throw new CtfdError(res.status, refusal(res, text) ?? (detail || fallback))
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

  async function announcements(): Promise<Announcement[]> {
    const { data } = await request("/notifications")
    return (data as any[]).map((n) => ({
      id: Number(n.id),
      title: String(n.title ?? ""),
      content: String(n.content ?? ""),
      date: String(n.date ?? ""),
    }))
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

  // Submits one of CTFd's HTML forms. Success is a redirect; failure re-renders the page.
  async function submitForm(path: string, fields: Record<string, string>): Promise<void> {
    const body = new URLSearchParams({ ...fields, nonce: await nonce() }).toString()
    const res = await doFetch(`${base}${path}`, {
      method: "POST",
      credentials: "same-origin",
      // Browsers hide the redirect behind an opaque response, which is all we need.
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    })
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return
    if (res.status === 429) throw new CtfdError(429, "too many attempts. Wait a moment and retry.")
    const errors = formErrors(await res.text())
    throw new CtfdError(res.status, errors.join(" ") || `rejected by CTFd (HTTP ${res.status})`)
  }

  // The CTF's configured name: CTFd's API only gives it to admins, but every page's <title> is it.
  async function ctfName(): Promise<string | null> {
    const res = await doFetch(`${base}/login`, { credentials: "same-origin" })
    const title = /<title>([^<]*)<\/title>/i.exec(await res.text())?.[1]
    const name = title
      ?.replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;|&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .trim()
    return name || null
  }

  // The forms redirect on success, but CTFd also redirects or accepts and then refuses: a
  // banned user or team, a password it wants changed, a lost session, an unconfirmed
  // email. So each change is confirmed by asking CTFd who we are now.
  async function register(name: string, email: string, password: string): Promise<void> {
    await submitForm("/register", { name, email, password })
    await request("/users/me")
  }

  async function login(nameOrEmail: string, password: string): Promise<void> {
    await submitForm("/login", { name: nameOrEmail, password })
    await request("/users/me")
  }

  async function submitTeamForm(path: string, name: string, password: string): Promise<void> {
    await submitForm(path, { name, password })
    const { data } = await request("/users/me")
    if (!data.team_id) throw new CtfdError(403, "CTFd did not add you to the team. Is your email confirmed? See /confirm")
  }

  async function logout(): Promise<void> {
    const res = await doFetch(`${base}/logout`, { credentials: "same-origin", redirect: "manual" })
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return
    const reason = refusal(res, await res.text()) ?? `HTTP ${res.status}`
    throw new CtfdError(res.status, `CTFd did not log you out: ${reason}`)
  }

  const createTeam = (name: string, password: string) => submitTeamForm("/teams/new", name, password)

  const joinTeam = (name: string, password: string) => submitTeamForm("/teams/join", name, password)

  // null means logged out.
  async function me(): Promise<User | null> {
    try {
      const { data } = await request("/users/me")
      return { id: Number(data.id), name: String(data.name), email: String(data.email ?? ""), teamId: data.team_id ?? null }
    } catch (e) {
      if (e instanceof CtfdError && (e.status === 401 || e.status === 403)) return null
      throw e
    }
  }

  async function account(): Promise<Account | null> {
    const user = await me()
    if (!user) return null
    const solvedIds = async (path: string) =>
      ((await request(path)).data as any[]).map((s) => Number(s.challenge_id))
    // Visibility settings can hide parts of this, so each piece fails on its own.
    const userSolvedIds = await solvedIds("/users/me/solves").catch(() => [])
    if (!user.teamId) return { user, team: null, userSolvedIds }
    const [{ data }, teamSolved] = await Promise.all([
      request("/teams/me"),
      solvedIds("/teams/me/solves").catch(() => []),
    ])
    const members = await Promise.all(
      ((data.members ?? []) as number[]).map((id) =>
        request(`/users/${id}`).then(
          (r) => String(r.data.name),
          () => `user #${id}`,
        ),
      ),
    )
    const score = typeof data.score === "number" ? data.score : null
    return { user, team: { name: String(data.name), score, members, solvedIds: teamSolved }, userSolvedIds }
  }

  async function setName(name: string): Promise<void> {
    const token = await nonce()
    await request("/users/me", { method: "PATCH", headers: { "CSRF-Token": token }, body: JSON.stringify({ name }) })
  }

  // Wrong, rate-limited and paused submissions come back with error statuses
  // but still carry a verdict, so this does not go through request().
  async function attempt(ctfdId: number, flag: string): Promise<Attempt> {
    const res = await doFetch(`${base}/api/v1/challenges/attempt`, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json", "CSRF-Token": await nonce() },
      body: JSON.stringify({ challenge_id: ctfdId, submission: flag }),
    })
    const text = await res.text()
    let body: any = null
    try {
      body = JSON.parse(text)
    } catch {}
    if (typeof body?.data?.status !== "string") {
      const fallback = res.status === 403 ? "not allowed. Join a team first." : `submission failed (HTTP ${res.status})`
      throw new CtfdError(res.status, refusal(res, text) ?? fallback)
    }
    return { status: body.data.status, message: String(body.data.message ?? "") }
  }

  return {
    listChallenges,
    announcements,
    getChallenge,
    readHint,
    unlockHint,
    leaderboard,
    teams,
    register,
    login,
    logout,
    createTeam,
    joinTeam,
    me,
    ctfName,
    account,
    setName,
    attempt,
  }
}

export type Ctfd = ReturnType<typeof createCtfd>
