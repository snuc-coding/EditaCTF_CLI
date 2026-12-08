// A text session with a container challenge over the site's /pwn/<slug> websocket route.

// What the challenge's connection info points at, e.g. "wss://host/pwn/gatekeeper".
export function tunnelSlug(connectionInfo: string | null): string | null {
  return /\/pwn\/([a-z0-9-]+)(?![a-z0-9-])/.exec(connectionInfo ?? "")?.[1] ?? null
}

export function tunnelUrl(slug: string, loc: { protocol: string; host: string }): string {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/pwn/${slug}`
}

// The challenge is not trusted: drop escape sequences and control characters before display.
export function sanitize(text: string): string {
  return (
    text
      .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "    ")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
  )
}

// Splits a stream into finished lines and the unfinished rest, such as a prompt awaiting input.
export function splitLines(pending: string, chunk: string): { lines: string[]; rest: string } {
  const parts = (pending + chunk).split("\n")
  return { lines: parts.slice(0, -1), rest: parts[parts.length - 1] }
}

export type Tunnel = { send(line: string): void; close(): void }

export function openTunnel(
  url: string,
  on: { open(): void; text(chunk: string): void; close(reason: string): void },
): Tunnel {
  const ws = new WebSocket(url)
  ws.binaryType = "arraybuffer"
  const decoder = new TextDecoder("utf-8", { fatal: false })
  let opened = false
  ws.onopen = () => {
    opened = true
    on.open()
  }
  ws.onmessage = (e) => {
    const text = typeof e.data === "string" ? e.data : decoder.decode(e.data as ArrayBuffer, { stream: true })
    on.text(sanitize(text))
  }
  ws.onclose = (e) =>
    on.close(
      opened
        ? e.reason || "connection closed"
        : e.code === 1006
          ? "could not connect (you may be logged out or have too many sessions open, or the container is down)"
          : e.reason || `could not connect (code ${e.code})`,
    )
  return {
    send: (line) => ws.readyState === WebSocket.OPEN && ws.send(new TextEncoder().encode(`${line}\n`)),
    close: () => ws.close(),
  }
}
