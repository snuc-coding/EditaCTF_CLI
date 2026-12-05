// Turns terminal output into React nodes without ever injecting HTML: challenge
// text and team names are user-controlled and share an origin with CTFd.
import type React from "react"

// Only two things are recognised: the colour spans emitted by `ls`, and CTFd file paths.
const TOKEN = /<span class="(text-term-[a-z]+)">([^<>]*)<\/span>|(?<=^|\s)(\/files\/[^\s"'<>]+)/g

export function renderLine(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index!
    if (at > last) out.push(text.slice(last, at))
    if (m[3]) {
      out.push(
        <a key={at} href={m[3]} className="underline text-term-accent" download>
          {m[3]}
        </a>,
      )
    } else {
      out.push(
        <span key={at} className={m[1]}>
          {m[2]}
        </span>,
      )
    }
    last = at + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
