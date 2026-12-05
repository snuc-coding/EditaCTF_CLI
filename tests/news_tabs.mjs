// Announcements against a real CTFd with several tabs of one account open: they must
// share one event stream, hand it over, and agree on what has been read.
// usage: node tests/news_tabs.mjs SITE_URL ADMIN_TOKEN_FILE
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { openTerminal, sleep } from "./browser.mjs"

const [site, tokenFile] = process.argv.slice(2)
const token = readFileSync(tokenFile, "utf8").trim()
const announce = (title, type = "toast", sound = false) =>
  fetch(`${site}/api/v1/notifications`, {
    method: "POST",
    headers: { Authorization: `Token ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ title, content: "body", type, sound }),
  }).then((r) => r.status)

// Counts the event streams each tab holds open
// and the notes it plays
const COUNT = `window.__notes = 0; const start = OscillatorNode.prototype.start
OscillatorNode.prototype.start = function (...a) { window.__notes++; return start.apply(this, a) }
window.__streams = new Set(); window.EventSource = class extends EventSource {
  constructor(...a) { super(...a); window.__streams.add(this) }
  close() { window.__streams.delete(this); super.close() }
}`
const streams = (tab) => tab.evaluate("window.__streams.size")
const text = (tab, selector) => tab.evaluate(`document.querySelector('${selector}')?.innerText ?? ""`)
const toast = '[data-testid="toast"]'

let failed = false
const expect = (label, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} news tabs: ${label}${ok ? "" : "  " + extra}`)
  failed ||= !ok
}
async function until(check, seconds = 8) {
  for (let i = 0; i < seconds * 10; i++) {
    if (await check()) return true
    await sleep(100)
  }
  return false
}

const browser = await openTerminal(`${site}/`)
// Only the instrumented tabs below should be on the site
await browser.evaluate(`location.href = "about:blank"`)
try {
  const a = await browser.newTab(COUNT)
  expect("guests open no stream", (await streams(a)) === 0)
  const password = randomBytes(12).toString("hex")
  await a.run(`auth register tabs${Date.now()} tabs${Date.now()}@test.local`, 2500, [password, password])
  const b = await browser.newTab(COUNT)
  const c = await browser.newTab(COUNT)
  const total = async (...tabs) => (await Promise.all(tabs.map(streams))).reduce((x, y) => x + y, 0)
  await sleep(1500)
  expect("three tabs, one stream", (await total(a, b, c)) === 1, `${await total(a, b, c)}`)

  const title = `first ${Date.now()}`
  expect("admin can announce", (await announce(title)) === 200)
  const all = (tabs, t) => until(async () => (await Promise.all(tabs.map((x) => text(x, toast)))).every((s) => s.includes(t)))
  // well inside the 30 second poll, so this came over the stream
  expect("every tab is told at once", await all([a, b, c], title))

  await b.run("news", 500)
  expect("reading in one tab clears the others", await until(async () => (await text(a, toast)) === "" && (await text(c, toast)) === "" && (await text(a, "footer button")) === "news"))

  await b.evaluate(`document.querySelector('[aria-label="Close announcements"]').click()`)

  const holder = [a, b, c][(await Promise.all([a, b, c].map(streams))).indexOf(1)]
  const rest = [a, b, c].filter((x) => x !== holder)
  await holder.close()
  expect("another tab takes the stream over", await until(async () => (await total(...rest)) === 1), `${await total(...rest)}`)
  const second = `second ${Date.now()}`
  await announce(second)
  expect("still told at once afterwards", await all(rest, second))

  const [x, y] = rest
  const popup = '[data-testid="alert"]'
  const badge = (tab) => text(tab, "footer button")
  const press = (tab) => tab.evaluate(`document.querySelector('${popup} button').click()`)
  const both = (check) => until(async () => (await Promise.all(rest.map(check))).every(Boolean))
  await x.run("news", 500) // read everything so far
  await x.evaluate(`document.querySelector('[aria-label="Close announcements"]').click()`)
  await both(async (t) => (await badge(t)) === "news")

  const quiet = `quiet ${Date.now()}`
  await announce(quiet, "background")
  expect("background one only counts as unread", await both(async (t) => /^news\s*1$/.test(await badge(t))))
  await sleep(500)
  expect("and raises nothing", (await Promise.all(rest.map(async (t) => (await text(t, popup)) + (await text(t, toast))))).every((s) => !s.includes(quiet)))

  const [one, two] = [`alert one ${Date.now()}`, `alert two ${Date.now()}`]
  await announce(one, "alert")
  await announce(two, "alert")
  expect("alerts pop up in every tab, oldest first", await both(async (t) => {
    const s = await text(t, popup)
    return s.includes(one) && !s.includes(two) && s.includes("1 more waiting")
  }))
  expect("and raise no toast", (await Promise.all(rest.map((t) => text(t, toast)))).every((s) => !s.includes("alert ")))
  await x.key("Enter", 13)
  await sleep(300)
  expect("a stray Enter does not dismiss one", (await text(x, popup)).includes(one))
  await x.evaluate("location.reload()")
  await sleep(2500)
  expect("an unacknowledged alert survives a reload", (await text(x, popup)).includes(one))
  await press(x)
  expect("acknowledging moves on, in every tab", await both(async (t) => (await text(t, popup)).includes(two)))
  await y.key("Escape", 27)
  expect("escape acknowledges the last", await both(async (t) => (await text(t, popup)) === ""))
  expect("acknowledged alerts are not unread", await both(async (t) => /^news\s*1$/.test(await badge(t))))
  expect("focus is back on the prompt", await y.evaluate(`document.activeElement?.getAttribute("aria-label") === "Terminal input"`))

  const notes = async () => (await Promise.all(rest.map((t) => t.evaluate("window.__notes")))).reduce((m, n) => m + n, 0)
  expect("silent unless asked for", (await notes()) === 0, `${await notes()}`)
  // both tabs have been typed in or can be, so each could play
  for (const t of rest) await t.run("date", 300)
  await announce(`loud ${Date.now()}`, "toast", true)
  await until(async () => (await notes()) > 0)
  await sleep(1000)
  expect("a sound plays in one tab only", (await notes()) === 2, `${await notes()}`)

  await rest[0].run("auth logout", 2500)
  expect("logging out reaches the other tab", await until(async () => (await text(rest[1], "footer")).includes("Guest mode")))
  expect("no stream once logged out", await until(async () => (await total(...rest)) === 0), `${await total(...rest)}`)
  const errors = [a, b, c].flatMap((x) => x.exceptions)
  expect("no uncaught exceptions", errors.length === 0, errors.join(" | ").slice(0, 300))
} finally {
  await browser.close()
}
process.exit(failed ? 1 : 0)
