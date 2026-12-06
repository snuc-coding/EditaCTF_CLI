// A minimal Chromium driver over the DevTools protocol, so UI tests need no npm packages.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function openTerminal(url) {
  const profile = mkdtempSync(join(tmpdir(), "ui-test-"))
  const chrome = spawn("chromium", [
    // CI runners do not allow Chromium's sandbox; the pages loaded are our own
    ...(process.env.CI ? ["--no-sandbox"] : []),
    "--headless", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1200,800", "about:blank"])
  let port
  for (let i = 0; i < 200 && !port; i++) {
    await sleep(100)
    try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0] } catch {}
  }
  const api = `http://127.0.0.1:${port}/json`
  const pages = await (await fetch(`${api}/list`)).json()
  const first = await attach(pages.find((p) => p.type === "page").webSocketDebuggerUrl, url)
  const tabs = [first]

  return {
    ...first,
    // Another tab of the same browser. initScript runs before the page's own scripts.
    async newTab(initScript) {
      const target = await (await fetch(`${api}/new?about:blank`, { method: "PUT" })).json()
      const tab = await attach(target.webSocketDebuggerUrl, url, initScript)
      tabs.push(tab)
      return { ...tab, close: async () => { tab.disconnect(); await fetch(`${api}/close/${target.id}`) } }
    },
    async close() {
      for (const tab of tabs) tab.disconnect()
      chrome.kill()
      await sleep(500)
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
    },
  }
}

async function attach(socketUrl, url, initScript) {
  const ws = new WebSocket(socketUrl)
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
  const type = async (text) => {
    await evaluate(`document.querySelector("[role=tabpanel]:not(.hidden) input").focus()`)
    await send("Input.insertText", { text })
    await sleep(100)
  }
  await send("Runtime.enable")
  await send("Page.enable")
  if (initScript) await send("Page.addScriptToEvaluateOnNewDocument", { source: initScript })
  await send("Page.navigate", { url })
  await sleep(2500)

  return {
    evaluate,
    exceptions,
    type,
    key,
    // Runs a command, answering any password prompts with `secrets`, waits for the
    // prompt to return, and gives back the new output.
    async run(command, settle = 600, secrets = []) {
      await type(command)
      await key("Enter", 13)
      for (const secret of secrets) {
        for (let i = 0; i < 100 && !(await evaluate(`!!document.querySelector('input[type="password"]')`)); i++) await sleep(100)
        await type(secret)
        await key("Enter", 13)
      }
      await sleep(settle)
      for (let i = 0; i < 100 && !(await evaluate(`!!document.querySelector("[role=tabpanel]:not(.hidden) input")`)); i++) await sleep(200)
      const all = await evaluate(`document.querySelector("[role=tabpanel]:not(.hidden) section").innerText`)
      return all.slice(all.lastIndexOf("$ " + command.split(" ")[0]))
    },
    async screenshot(path) {
      await send("Page.bringToFront")
      writeFileSync(path, Buffer.from((await send("Page.captureScreenshot")).data, "base64"))
    },
    disconnect: () => ws.close(),
  }
}
