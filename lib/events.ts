// CTFd pushes notifications over server-sent events (/events). All of an account's
// tabs in one browser share a single connection: whichever holds a Web Lock opens
// the stream, and passes on what it hears over a BroadcastChannel. When that tab
// closes, the lock goes to the next one.
import type { Announcement, Delivery } from "@/lib/ctfd"

const CHECK_MS = 30_000

// Needs a secure context (HTTPS or localhost); without it, callers keep polling.
export const canShareEvents = () =>
  typeof EventSource === "function" && typeof BroadcastChannel === "function" && Boolean(navigator.locks)

type Handlers = {
  pushed: (item: Announcement, delivery: Delivery) => void // a notification arrived
  resync: () => void // fetch the list: just connected, or the stream is down
}

export function shareEvents(userId: number, { pushed, resync }: Handlers): () => void {
  const abort = new AbortController()
  let source: EventSource | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  let release = () => {}

  const connect = () => {
    source = new EventSource("/events")
    // also after every automatic reconnect, to pick up anything missed
    source.onopen = resync
    source.addEventListener("notification", (e) => {
      try {
        const n = JSON.parse((e as MessageEvent).data)
        const delivery: Delivery = { type: n.type === "alert" || n.type === "background" ? n.type : "toast", sound: n.sound === true }
        pushed({ id: Number(n.id), title: String(n.title ?? ""), content: String(n.content ?? ""), date: String(n.date ?? "") }, delivery)
      } catch {
        resync()
      }
    })
  }

  navigator.locks
    .request(`edita-ctf:events:${userId}`, { signal: abort.signal }, () => {
      if (abort.signal.aborted) return
      return new Promise<void>((resolve) => {
        release = resolve
        connect()
        timer = setInterval(() => {
          if (source?.readyState === EventSource.OPEN) return
          resync()
          // CLOSED means the browser has given up, e.g. after an error response
          if (source?.readyState === EventSource.CLOSED) connect()
        }, CHECK_MS)
      })
    })
    .catch(() => {}) // aborted while still waiting for the lock

  return () => {
    abort.abort()
    clearInterval(timer)
    source?.close()
    release()
  }
}
