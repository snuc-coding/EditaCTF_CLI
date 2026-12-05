// Organiser announcements (CTFd notifications): a toast when one arrives, and a
// side panel with all of them. Content is only ever rendered as text.
import { useCallback, useEffect, useRef, useState } from "react"
import type { Announcement, Ctfd } from "@/lib/ctfd"

const POLL_MS = 30_000
const TOAST_MS = 12_000

export function useNews(ctfd: Ctfd, seen: number, setSeen: (id: number) => void) {
  const [items, setItems] = useState<Announcement[]>([]) // newest first
  const [open, setOpen] = useState(false)
  const [toast, setToast] = useState<{ item: Announcement; more: number } | null>(null)
  const announced = useRef(seen) // newest id that has had its toast

  const refresh = useCallback(async () => {
    try {
      setItems((await ctfd.announcements()).sort((a, b) => b.id - a.id))
    } catch {
      // keep what we have; the next poll retries
    }
  }, [ctfd])

  useEffect(() => {
    const poll = () => {
      if (!document.hidden) refresh()
    }
    refresh()
    const timer = setInterval(poll, POLL_MS)
    document.addEventListener("visibilitychange", poll)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", poll)
    }
  }, [refresh])

  useEffect(() => {
    const fresh = items.filter((a) => a.id > announced.current)
    if (!fresh.length) return
    announced.current = fresh[0].id
    setToast({ item: fresh[0], more: fresh.length - 1 })
  }, [items])

  // Anything on screen in the panel counts as read
  useEffect(() => {
    if (!open) return
    setToast(null)
    if (items.length && items[0].id > seen) setSeen(items[0].id)
  }, [open, items, seen, setSeen])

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
    toast,
    dismiss: () => setToast(null),
    unread: items.filter((a) => a.id > seen).length,
    refresh,
  }
}

type News = ReturnType<typeof useNews>

const when = (date: string) => {
  const d = new Date(date)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
}

export function NewsOverlay({ news }: { news: News }) {
  const { items, open, toast } = news
  return (
    <>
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
