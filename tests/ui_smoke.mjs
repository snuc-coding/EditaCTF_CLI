// Drives the built UI in headless Chromium against a canned stand-in for CTFd.
// usage: node tests/ui_smoke.mjs BUILD_DIR [SCREENSHOT.png]     (needs `chromium` on PATH)
import { readFileSync, existsSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join, normalize } from "node:path"
import { openTerminal } from "./browser.mjs"

const [dir, shot] = process.argv.slice(2)
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".txt": "text/plain" }
const challenge = { id: 1, name: "ret2win", category: "pwn", value: 100, tags: [{ value: "slug:ret2win" }, { value: "daily" }] }
const api = {
  "/api/v1/challenges": [challenge],
  "/api/v1/challenges/1": { ...challenge, tags: [], description: "beginner", connection_info: "websocat wss://x", files: ["/files/a/chall"], hints: [] },
  "/api/v1/scoreboard": [{ pos: 1, name: '<span><img src=x onerror="window.pwned=1">', score: 100 }],
}

const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname
  if (path.startsWith("/api/v1/")) {
    const found = api[path]
    res.writeHead(found ? 200 : 403, { "Content-Type": "application/json" })
    return res.end(JSON.stringify(found ? { success: true, data: found } : { success: false }))
  }
  const file = join(dir, normalize(path === "/" ? "/index.html" : path))
  if (!existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end()
  res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" })
  res.end(readFileSync(file))
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const url = `http://127.0.0.1:${server.address().port}/`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const page = await openTerminal(url)
const { run, evaluate, type, key, exceptions } = page
let failed = false
try {
  if (shot) await page.screenshot(shot)
  const expect = (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ui: ${label}`); failed ||= !ok }

  expect("link to the classic CTFd view", await evaluate(`!!document.querySelector('a[href="/ctfd"]')`))
  const banner = await evaluate(`document.querySelector('[data-testid="banner"]').innerText`)
  expect("welcome banner", banner.includes("guest@EditaCTF") && banner.includes("classic CTFd view") && banner.includes("editactf.tech"))
  expect("maintainer line", banner.includes("Made and maintained by Team Edita @ The SNUC Coding Club"))
  expect("banner starts at the top", await evaluate(`document.querySelector("section").scrollTop === 0`))
  await evaluate(`[...document.querySelectorAll("button")].find((b) => b.innerText === "rules").click()`)
  await sleep(600)
  expect("starter button runs its command", (await evaluate(`document.querySelector("section").innerText`)).includes("EditaCTF Rules"))
  await run("clear")
  await run("fastfetch")
  expect("fastfetch shows the banner again", await evaluate(`document.querySelectorAll('[data-testid="banner"]').length === 1`))
  await run("clear")
  expect("renders the prompt", (await evaluate("document.body.innerText")).includes("guest@EditaCTF:/$"))
  expect("help", (await run("help")).includes("Available commands:"))
  expect("help <command>", (await run("help challenge")).toLowerCase().includes("submit"))
  expect("ls", (await run("ls")).includes("challenges/"))
  expect("ls colours directories", (await evaluate(`!!document.querySelector("section span.text-term-dir")`)))
  expect("challenge list table", /ret2win.*pwn.*100/.test(await run("challenges")))
  expect("challenge detail", (await run("challenge ret2win")).includes("websocat wss://x"))
  expect("file link", await evaluate(`!!document.querySelector('a[href="/files/a/chall"]')`))
  expect("rules", (await run("cat rules.txt")).includes("EditaCTF Rules"))
  expect("hostile team name stays text", (await run("leaderboard")).includes("onerror") && !(await evaluate("window.pwned || document.querySelector('img')")))
  expect("subcommand with quotes", (await run("team create 'a b'")).includes("auth login"))
  expect("password on the command line refused", (await run("team create 'a b' 'c d'")).includes("too many arguments"))
  expect("typed password masked", (await evaluate("document.body.innerText")).includes("team create 'a b' ********"))
  const hidden = () => evaluate(`!!document.querySelector('input[type="password"]')`)
  await type("auth login ada")
  await key("Enter", 13)
  await sleep(200)
  expect("login asks for a hidden password", await hidden())
  await type("s3cret-value")
  expect("password not on screen while typing", !(await evaluate("document.body.innerText")).includes("s3cret-value"))
  await key("Enter", 13)
  await sleep(600)
  const screen = await evaluate("document.body.innerText")
  expect("password masked afterwards", screen.includes("Password: ********") && !screen.includes("s3cret-value"))
  expect("back to the command line", !(await hidden()))
  await type("auth register ada ada@example.com")
  await key("Enter", 13)
  await sleep(200)
  await type("one")
  await key("Enter", 13)
  await sleep(200)
  await type("two")
  await key("Enter", 13)
  await sleep(300)
  expect("mismatched confirmation refused", (await evaluate("document.body.innerText")).includes("passwords do not match"))
  await type("auth login ada")
  await key("Enter", 13)
  await sleep(200)
  await key("Escape", 27)
  await sleep(200)
  expect("escape cancels the prompt", (await evaluate("document.body.innerText")).includes("auth login: cancelled") && !(await hidden()))
  const kept = await evaluate("JSON.stringify(localStorage)")
  expect("no password in localStorage", !kept.includes("s3cret-value") && !kept.includes("c d"))
  await type("cat ru")
  await key("Tab", 9)
  await sleep(200)
  expect("tab completion", (await evaluate(`document.querySelector("input").value`)) === "cat rules.txt ")
  const line = () => evaluate(`document.querySelector("input").value`)
  const listed = () => evaluate(`[...document.querySelectorAll('[data-testid="suggestions"]')].map((e) => e.innerText)`)
  const clear = () => evaluate(`(() => { const i = document.querySelector("input"); i.focus(); i.select(); document.execCommand("delete") })()`)
  const tab = async (text) => {
    await clear()
    if (text) await type(text)
    await key("Tab", 9)
    await sleep(200)
  }
  const output = () => evaluate(`document.querySelector("section").childElementCount`)
  await clear()
  const before = await output()
  await tab("ls ")
  await key("Tab", 9)
  await sleep(200)
  expect("tab keeps trailing space", (await line()) === "ls ")
  expect("candidates listed once", (await listed()).length === 1 && (await listed())[0].includes("rules.txt"))
  expect("candidates stay out of the scrollback", (await output()) === before + 1)
  await type("ru")
  expect("typing dismisses candidates", (await listed()).length === 0)
  await tab("cat    ")
  expect("tab keeps repeated spaces", (await line()) === "cat    ")
  await tab("  hel")
  expect("tab keeps leading space", (await line()) === "  help ")
  await tab('cat "')
  expect("tab keeps an opening quote", (await line()) === 'cat "')
  await tab("team create ")
  expect("no subcommands after the subcommand", (await line()) === "team create " && (await listed()).length === 0)
  await tab("")
  expect("tab on an empty line lists commands", (await listed())[0]?.includes("help"))
  await key("Escape", 27)
  await sleep(200)
  expect("escape dismisses candidates", (await listed()).length === 0)
  const usage = async (command, complaint) => {
    await clear()
    const out = await run(command)
    expect(`usage shown for '${command}'`, out.includes(complaint) && out.includes("Usage:") && !out.includes("undefined"))
  }
  await usage("auth", "auth: missing subcommand")
  await usage("auth bogus", "unknown subcommand 'bogus'")
  await usage("auth login", "missing name or email")
  await usage("auth register ada", "missing email")
  await usage("team create", "missing team name")
  await usage("profile name", "missing display name")
  await usage("cat", "cat: missing file")
  await usage("cat --refresh", "cat: missing file")
  await usage("open", "open: missing file")
  await usage("challenge", "missing challenge id")
  await usage("challenge ret2win -s", "missing flag")
  await usage("challenges -f", "missing filter text")
  await usage("team --help", "team create <name>")
  await usage("help auth", "auth login <name-or-email>")
  for (const word of ["constructor", "toString", "__proto__"]) expect(`${word} is not a command`, (await run(word)).includes("command not found"))
  expect("help for a non-command", (await run("help constructor")).includes("No detailed help"))
  expect("--filter=text filters", (await run("challenges --filter=nomatch")).includes("No challenges found"))
  expect("every command has help", await (async () => {
    for (const name of ["date", "help", "ls", "cd", "cat", "export", "challenge", "challenges", "clear", "pwd", "whoami", "open", "rules", "leaderboard", "teams", "reload", "team", "profile", "auth", "theme", "fastfetch"])
      if (!(await run(`help ${name}`)).includes("Usage:")) return false
    return true
  })())
  // The terminal window's own colour, and the page behind it (as sRGB bytes)
  const background = () => evaluate(`getComputedStyle(document.querySelector('[role="region"]')).backgroundColor`)
  const page_ = () => evaluate(`(() => { const c = document.createElement("canvas").getContext("2d"); c.fillStyle = getComputedStyle(document.querySelector("main")).backgroundColor; c.fillRect(0, 0, 1, 1); return "rgb(" + [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).join(", ") + ")" })()`)
  const apart = async () => {
    const [a, b] = [await background(), await page_()].map((c) => c.match(/\d+/g).map(Number))
    return Math.max(...a.map((v, i) => Math.abs(v - b[i]))) >= 10
  }
  await clear()
  expect("default theme", (await background()) === "rgb(0, 0, 0)")
  expect("terminal stands out from the page", await apart())
  expect("theme list", /\* editactf[\s\S]*nord[\s\S]*solarized-light/.test(await run("theme")))
  await tab("theme nor")
  expect("theme names complete", (await line()) === "theme nord ")
  await clear()
  expect("theme switch", (await run("theme nord")).includes("Theme set to Nord"))
  expect("theme colours the terminal", (await background()) === "rgb(46, 52, 64)")
  expect("terminal stands out in a dark theme", await apart())
  await run("theme solarized-light")
  expect("light theme", (await background()) === "rgb(253, 246, 227)" && (await evaluate(`document.documentElement.style.colorScheme`)) === "light")
  if (shot) await page.screenshot(shot.replace(/\.png$/, "-light.png"))
  expect("terminal stands out in a light theme", await apart())
  await evaluate("location.reload()")
  await sleep(1500)
  expect("theme survives a reload", (await background()) === "rgb(253, 246, 227)")
  expect("unknown theme", (await run("theme nope")).includes("unknown theme 'nope'"))
  await run("theme editactf")
  expect(`no uncaught exceptions ${exceptions.join(" | ").slice(0, 300)}`, exceptions.length === 0)
} finally {
  await page.close()
  server.close()
}
process.exit(failed ? 1 : 0)
