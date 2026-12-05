// Runs lib/ctfd.ts against the throwaway CTFd that ctfd_phase0.py has populated.
// usage: node tests/ctfd_client.ts BASE_URL
import { randomBytes } from "node:crypto"
import { createCtfd } from "../lib/ctfd.ts"
import { buildFs } from "../lib/fs.ts"

const base = process.argv[2]
let failures = 0
function check(label: string, ok: unknown, detail: unknown = "") {
  console.log(`${ok ? "PASS" : "FAIL"} client: ${label}${ok ? "" : "  -> " + JSON.stringify(detail)}`)
  if (!ok) failures++
}

// Node has no cookie jar; this stands in for the browser.
function browser() {
  const jar = new Map<string, string>()
  return async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "))
    const res = await fetch(url, { ...init, headers, redirect: "manual" })
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0].split("=")
      jar.set(k, v)
    }
    return res
  }
}

async function form(f: ReturnType<typeof browser>, path: string, fields: Record<string, string>) {
  const html = await (await f(base + path)).text()
  const nonce = /['"]csrfNonce['"]:\s*['"]([0-9a-f]+)/.exec(html)![1]
  return f(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, nonce }).toString(),
  })
}

const anonymous = createCtfd({ base, fetch: browser() })
const denied = await anonymous.listChallenges().then(() => null, (e) => e)
check("logged-out listing of private challenges is a readable error", denied?.status === 403, String(denied))

const session = browser()
const password = randomBytes(16).toString("hex")
check("register", (await form(session, "/register", { name: "carol", email: "carol@example.com", password })).status === 302)
check("create team", (await form(session, "/teams/new", { name: "team-two", password })).status === 302)
const ctfd = createCtfd({ base, fetch: session })

const list = await ctfd.listChallenges()
const c = list[0]
check("slug, difficulty and daily come from tags", c?.id === "ret2win" && c.difficulty === "easy" && c.daily, c)
check("unsolved for a new team", c?.solved === false, c)

const detail = await ctfd.getChallenge(c.ctfdId)
check("detail has connection info", detail.connectionInfo?.includes("websocat"), detail)
check("one locked free hint", detail.hints.length === 1 && detail.hints[0].cost === 0 && detail.hints[0].content === null, detail.hints)
const id = detail.hints[0].id
check("locked hint reads as null", (await ctfd.readHint(id)) === null)
await ctfd.unlockHint(id)
check("hint readable after unlock", (await ctfd.readHint(id)) === "find win()")

const board = await ctfd.leaderboard()
check("leaderboard", board[0]?.team === "team-one" && board[0].score === 100 && board[0].rank === 1, board)
const teams = await ctfd.teams()
check("teams with scores", teams.length === 2 && teams[0].score === 100 && teams[1].score === 0, teams)

const root = buildFs(list)
const challenges = root.children!.find((n) => n.name === "challenges")!
check("file tree", challenges.children![0].children![0].path === "/challenges/pwn/ret2win", challenges)

process.exit(failures ? 1 : 0)
