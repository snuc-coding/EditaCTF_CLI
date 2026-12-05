// The terminal UI in a real browser against a real CTFd, behind the deployment nginx.
// usage: node tests/ui_e2e.mjs SITE_URL     (after ctfd_phase0.py has populated CTFd)
import { randomBytes } from "node:crypto"
import { openTerminal } from "./browser.mjs"

const page = await openTerminal(process.argv[2])
const { run, evaluate } = page
const password = randomBytes(12).toString("hex")
let failed = false
async function expect(label, command, pattern, secrets) {
  const out = command === null ? await evaluate("document.body.innerText") : await run(command, 1500, secrets)
  const ok = pattern.test(out)
  console.log(`${ok ? "PASS" : "FAIL"} e2e ui: ${label}${ok ? "" : "  -> " + JSON.stringify(out.slice(-300))}`)
  failed ||= !ok
}

try {
  await expect("logged out", null, /Guest mode/)
  await expect("register", "auth register erin erin@example.com", /Registered and logged in/, [password, password])
  await expect("create team with spaces", "team create 'Null Pointers'", /created and joined/, [`${password} x`, `${password} x`])
  await expect("header shows identity and team", null, /Signed in: erin · Team: Null Pointers/)
  await expect("challenge list", "challenges", /ret2win/)
  await expect("challenge detail", "challenge ret2win", /websocat/)
  await expect("free hint", "challenge ret2win -i", /find win\(\)/)
  await expect("wrong flag", "challenge ret2win -s editaCTF{nope}", /Incorrect/i)
  await expect("correct flag", "challenge ret2win -s editaCTF{phase0}", /Correct! \+100/)
  await expect("score in header", null, /Score: 100 · Solved: 1/)
  await expect("leaderboard", "leaderboard", /Null Pointers/)
  await expect("rename", "profile name 'Erin Example'", /updated to 'Erin Example'/)
  await expect("logout", "auth logout", /Logged out/)
  await expect("wrong password", "auth login erin@example.com", /incorrect/i, ["wrong-password"])
  await expect("login with quoted name", "auth login 'Erin Example'", /Logged in/, [password])
  await expect("team show", "team show", /Members: Erin Example/)
  await expect("password never shown", null, new RegExp(`^(?![\\s\\S]*${password})`))
  const stored = await evaluate("JSON.stringify(localStorage)")
  const clean = !stored.includes(password)
  console.log(`${clean ? "PASS" : "FAIL"} e2e ui: password not kept in localStorage`)
  const quiet = page.exceptions.length === 0
  console.log(`${quiet ? "PASS" : "FAIL"} e2e ui: no uncaught exceptions ${page.exceptions.join(" | ").slice(0, 300)}`)
  failed ||= !clean || !quiet
} finally {
  await page.close()
}
process.exit(failed ? 1 : 0)
