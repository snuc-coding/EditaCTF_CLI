// Organiser announcements (CTFd notifications), all listed in a side panel. On
// arrival a "toast" one raises a toast, an "alert" one a pop-up that waits to be
// acknowledged, and a "background" one only counts as unread. Any of them may come
// with a sound. One whose delivery we did not hear (see Delivery) gets a silent toast.
// Content is only ever rendered as text.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { Announcement, Ctfd, Delivery } from "@/lib/ctfd"
import { canShareEvents, shareEvents } from "@/lib/events"
import { chime } from "@/lib/sound"
import { useLocalStorage } from "@/lib/storage"

const POLL_MS = 30_000
// With a live stream, fetching only catches what it does not report, such as deletions
const LIVE_POLL_MS = 5 * 60_000
const TOAST_MS = 12_000

// What is remembered about an announcement that is not a plain toast. "read" is an
// acknowledged alert.
type Mark = "alert" | "background" | "read"
type Marks = Record<number, Mark>

type Message = { items: Announcement[] } | { pushed: Announcement; delivery: Delivery } | { seen: number } | { acked: number }

const newestFirst = (items: Announcement[]) => [...items].sort((a, b) => b.id - a.id)
const withItem = (items: Announcement[], item: Announcement) => newestFirst([item, ...items.filter((a) => a.id !== item.id)])

// userId is null for guests, who cannot open the event stream and so only poll.
export function useNews(ctfd: Ctfd, userId: number | null, seen: number, setSeen: (id: number) => void) {
  const [items, setItems] = useState<Announcement[]>([]) // newest first
  const [open, setOpen] = useState(false)
  const [toast, setToast] = useState<{ item: Announcement; more: number } | null>(null)
  const announced = useRef(seen) // newest id already considered for a toast
  // Stored, so that an unacknowledged alert comes back after a reload
  const [marks, setMarks] = useLocalStorage<Marks>("edita-ctf:news-marks", {})

  const channel = useRef<BroadcastChannel | null>(null) // to this account's other tabs
  const post = useCallback((message: Message) => channel.current?.postMessage(message), [])

  const refresh = useCallback(async () => {
    try {
      const list = newestFirst(await ctfd.announcements())
      setItems(list)
      return list
    } catch {
      return null // keep what we have; the next poll retries
    }
  }, [ctfd])

  const receive = useCallback(
    (item: Announcement, { type, sound }: Delivery) => {
      if (type !== "toast") setMarks((m) => (m[item.id] ? m : { ...m, [item.id]: type }))
      if (sound) chime(item.id)
      setItems((current) => withItem(current, item))
    },
    [setMarks],
  )

  const markRead = useCallback((id: number) => setMarks((m) => ({ ...m, [id]: "read" })), [setMarks])

  const live = userId !== null && canShareEvents()

  useEffect(() => {
    if (typeof BroadcastChannel !== "function") return
    const tabs = new BroadcastChannel(`edita-ctf:news:${userId ?? "guest"}`)
    tabs.onmessage = ({ data }: MessageEvent<Message>) => {
      if ("items" in data) setItems(data.items)
      else if ("pushed" in data) receive(data.pushed, data.delivery)
      else if ("acked" in data) markRead(data.acked)
      else {
        // read in another tab
        setSeen(data.seen)
        announced.current = Math.max(announced.current, data.seen)
        setToast((t) => (t && t.item.id <= data.seen ? null : t))
      }
    }
    channel.current = tabs
    return () => {
      channel.current = null
      tabs.close()
    }
  }, [userId, setSeen, receive, markRead])

  useEffect(() => {
    if (!live) return
    return shareEvents(userId, {
      pushed: (item, delivery) => {
        receive(item, delivery)
        post({ pushed: item, delivery })
      },
      resync: async () => {
        const list = await refresh()
        if (list) post({ items: list })
      },
    })
  }, [live, userId, refresh, receive, post])

  useEffect(() => {
    const poll = () => {
      if (!document.hidden) refresh()
    }
    refresh()
    const timer = setInterval(poll, live ? LIVE_POLL_MS : POLL_MS)
    document.addEventListener("visibilitychange", poll)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", poll)
    }
  }, [live, refresh])

  useEffect(() => {
    const fresh = items.filter((a) => a.id > announced.current)
    if (!fresh.length) return
    announced.current = fresh[0].id
    const plain = fresh.filter((a) => !marks[a.id])
    if (plain.length) setToast({ item: plain[0], more: plain.length - 1 })
  }, [items, marks])

  // Anything on screen in the panel counts as read
  useEffect(() => {
    if (!open) return
    setToast(null)
    if (items.length && items[0].id > seen) {
      setSeen(items[0].id)
      post({ seen: items[0].id })
    }
  }, [open, items, seen, setSeen, post])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!open) return
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    document.addEventListener("keydown", close)
    return () => document.removeEventListener("keydown", close)
  }, [open])

  return {
    items,
    open,
    setOpen,
    // A fetch can beat the live event, so a toast may turn out not to have been one
    toast: toast && !marks[toast.item.id] ? toast : null,
    dismiss: () => setToast(null),
    alerts: items.filter((a) => marks[a.id] === "alert").reverse(), // oldest first
    acknowledge: (id: number) => {
      markRead(id)
      post({ acked: id })
    },
    unread: items.filter((a) => a.id > seen && marks[a.id] !== "read").length,
    refresh,
  }
}

type News = ReturnType<typeof useNews>

const when = (date: string) => {
  const d = new Date(date)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
}

// One pop-up per alert; `waiting` counts those queued behind it
function AlertDialog({ item, waiting, onClose }: { item: Announcement; waiting: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  // A layout effect, so that close() runs while still in the page and returns focus
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    // Not on the button: an Enter meant for the terminal must not dismiss this unread
    dialog?.focus()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      data-testid="alert"
      aria-labelledby="alert-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return
        e.preventDefault()
        e.stopPropagation() // leave the announcements panel as it is
        onClose()
      }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-term-warn bg-term-bg p-4 font-mono text-sm text-term-fg shadow-xl outline-none backdrop:bg-black/60"
    >
      <h2 id="alert-title" className="break-words font-bold text-term-warn">
        {item.title}
      </h2>
      <time className="text-xs text-term-muted">{when(item.date)}</time>
      <p className="mt-2 max-h-[50dvh] overflow-auto break-words whitespace-pre-wrap">{item.content}</p>
      <div className="mt-4 flex items-center justify-end gap-3">
        {waiting > 0 && <span className="text-xs text-term-muted">{waiting} more waiting</span>}
        <button type="button" className="cursor-pointer rounded border border-term-border px-3 py-1 hover:bg-term-page" onClick={onClose}>
          {waiting > 0 ? "Next" : "OK"}
        </button>
      </div>
    </dialog>
  )
}

export function NewsOverlay({ news }: { news: News }) {
  const { items, open, toast, alerts } = news
  const alert = alerts.at(0)
  return (
    <>
      {alert && <AlertDialog key={alert.id} item={alert} waiting={alerts.length - 1} onClose={() => news.acknowledge(alert.id)} />}
      <div role="status" className="pointer-events-none absolute right-3 top-3 z-10 w-[min(20rem,calc(100%-1.5rem))]">
        {toast && !open && (
          <div data-testid="toast" className="pointer-events-auto flex items-start gap-2 rounded-lg border border-term-accent bg-term-bg p-3 text-sm shadow-xl shadow-black/40">
            <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" onClick={() => news.setOpen(true)}>
              <div className="truncate font-bold text-term-accent">{toast.item.title}</div>
              <div className="line-clamp-3 break-words whitespace-pre-wrap">{toast.item.content}</div>
              {toast.more > 0 && <div className="text-xs text-term-muted">+{toast.more} more</div>}
            </button>
            <button type="button" aria-label="Dismiss" className="cursor-pointer text-term-muted hover:text-term-accent" onClick={news.dismiss}>
              ×
            </button>
          </div>
        )}
      </div>
      {open && (
        <aside aria-label="Announcements" className="absolute inset-y-0 right-0 z-20 flex w-[min(22rem,100%)] flex-col border-l border-term-border bg-term-bg text-sm shadow-xl shadow-black/40">
          <div className="flex items-center justify-between border-b border-term-border px-3 py-2">
            <h2 className="font-bold text-term-accent">Announcements</h2>
            <button type="button" aria-label="Close announcements" className="cursor-pointer text-term-muted hover:text-term-accent" onClick={() => news.setOpen(false)}>
              ×
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {items.length === 0 && <p className="px-3 py-3 text-term-muted">Nothing yet.</p>}
            {items.map((a) => (
              <article key={a.id} className="border-b border-term-border px-3 py-3">
                <h3 className="break-words font-bold">{a.title}</h3>
                <time className="text-xs text-term-muted">{when(a.date)}</time>
                <p className="mt-1 break-words whitespace-pre-wrap">{a.content}</p>
              </article>
            ))}
          </div>
        </aside>
      )}
    </>
  )
}
