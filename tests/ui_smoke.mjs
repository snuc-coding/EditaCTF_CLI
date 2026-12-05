// Drives the built UI in headless Chromium against a canned stand-in for CTFd.
// usage: node tests/ui_smoke.mjs BUILD_DIR [SCREENSHOT.png]     (needs `chromium` on PATH)
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { extname, join, normalize } from "node:path"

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

const profile = mkdtempSync(join(tmpdir(), "ui-smoke-"))
const chrome = spawn("chromium", ["--headless", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1200,800", "about:blank"])
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
try {
  let port
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100)
    try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0] } catch {}
  }
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const ws = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const waiting = new Map()
  const exceptions = []
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) waiting.get(m.id)(m.result)
    if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
  }
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++seq, r); ws.send(JSON.stringify({ id: seq, method, params })) })
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value
  const key = async (name, code) => {
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, text: type === "keyDown" && name === "Enter" ? "\r" : undefined })
  }
  await send("Runtime.enable")
  await send("Page.enable")
  await send("Page.navigate", { url })
  await sleep(2500)
  if (shot) writeFileSync(shot, Buffer.from((await send("Page.captureScreenshot")).data, "base64"))

  const run = async (command) => {
    await evaluate(`document.querySelector("input").focus()`)
    await send("Input.insertText", { text: command })
    await sleep(100)
    await key("Enter", 13)
    await sleep(600)
    return evaluate(`document.querySelector("section").innerText`)
  }
  const expect = (label, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ui: ${label}`); failed ||= !ok }

  expect("renders the prompt", (await evaluate("document.body.innerText")).includes("guest@EditaCTF:/$"))
  expect("help", (await run("help")).includes("Available commands:"))
  expect("help <command>", (await run("help challenge")).toLowerCase().includes("submit"))
  expect("ls", (await run("ls")).includes("challenges/"))
  expect("ls colours directories", (await evaluate(`!!document.querySelector("section span.text-emerald-400")`)))
  expect("challenge list table", /ret2win.*pwn.*100/.test(await run("challenges")))
  expect("challenge detail", (await run("challenge ret2win")).includes("websocat wss://x"))
  expect("file link", await evaluate(`!!document.querySelector('a[href="/files/a/chall"]')`))
  expect("rules", (await run("cat rules.txt")).includes("EditaCTF Rules"))
  expect("hostile team name stays text", (await run("leaderboard")).includes("onerror") && !(await evaluate("window.pwned || document.querySelector('img')")))
  expect("subcommand with quotes", (await run("team create 'a b' 'c d'")).includes("auth login"))
  expect("password masked", (await evaluate("document.body.innerText")).includes("team create 'a b' ********"))
  await evaluate(`document.querySelector("input").focus()`)
  await send("Input.insertText", { text: "cat ru" })
  await sleep(100)
  await key("Tab", 9)
  await sleep(200)
  expect("tab completion", (await evaluate(`document.querySelector("input").value`)) === "cat rules.txt ")
  expect(`no uncaught exceptions ${exceptions.join(" | ").slice(0, 300)}`, exceptions.length === 0)
  ws.close()
} finally {
  chrome.kill()
  server.close()
  await sleep(500)
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
}
process.exit(failed ? 1 : 0)
