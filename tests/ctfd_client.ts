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

const anonymous = createCtfd({ base, fetch: browser() })
const denied = await anonymous.listChallenges().then(() => null, (e) => e)
check("logged-out listing of private challenges is a readable error", denied?.status === 403, String(denied))

const failsWith = (p: Promise<unknown>) => p.then(() => "", (e) => String(e.message))

const ctfd = createCtfd({ base, fetch: browser() })
const password = randomBytes(16).toString("hex")
check("logged out: me() is null", (await ctfd.me()) === null)
await ctfd.register("carol", "carol@example.com", password)
check("register logs in", (await ctfd.me())?.name === "carol")
check("account without a team", (await ctfd.account())?.team === null)

await ctfd.logout()
check("logout", (await ctfd.me()) === null)
const badLogin = await failsWith(ctfd.login("carol", "wrong-password"))
check("wrong password shows CTFd's message", /incorrect/i.test(badLogin), badLogin)
await ctfd.login("carol@example.com", password)
check("login by email", (await ctfd.me())?.name === "carol")

const taken = await failsWith(createCtfd({ base, fetch: browser() }).register("carol", "other@example.com", password))
check("duplicate name shows CTFd's message", /taken/i.test(taken), taken)

const badJoin = await failsWith(ctfd.joinTeam("team-one", "wrong-password"))
check("wrong team password shows CTFd's message", badJoin && !/HTTP/.test(badJoin), badJoin)
await ctfd.createTeam("team-two", password)
const account = await ctfd.account()
check("create team", account?.team?.name === "team-two" && account.team.members[0] === "carol", account)

await ctfd.setName("carol2")
check("change display name", (await ctfd.me())?.name === "carol2")
const clash = await failsWith(ctfd.setName("bob"))
check("taken display name shows CTFd's message", /taken/i.test(clash), clash)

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

const wrong = await ctfd.attempt(c.ctfdId, "editaCTF{nope}")
check("wrong flag", wrong.status === "incorrect", wrong)
const right = await ctfd.attempt(c.ctfdId, "editaCTF{phase0}")
check("correct flag", right.status === "correct", right)
const again = await ctfd.attempt(c.ctfdId, "editaCTF{phase0}")
check("repeat flag", again.status === "already_solved", again)
const after = await ctfd.account()
check("solve and score show on the account", after?.team?.score === 100 && after.team.solvedIds.includes(c.ctfdId) && after.userSolvedIds.includes(c.ctfdId), after)
const loggedOut = await anonymous.attempt(c.ctfdId, "editaCTF{phase0}").then((r) => r.status, (e) => `error ${e.status}`)
check("logged-out submission is refused", /authentication_required|error 40/.test(loggedOut), loggedOut)

const joiner = createCtfd({ base, fetch: browser() })
await joiner.register("dave", "dave@example.com", password)
await joiner.joinTeam("team-two", password)
check("join team", (await joiner.account())?.team?.members.length === 2)

const root = buildFs(list)
const challenges = root.children!.find((n) => n.name === "challenges")!
check("file tree", challenges.children![0].children![0].path === "/challenges/pwn/ret2win", challenges)

process.exit(failures ? 1 : 0)
