// The welcome screen: a system-fetch style summary beside the EditaCTF mark, then
// ways in for people who would rather not guess commands.
import type { Theme } from "@/lib/theme"

// The slanted E of the favicon
const LOGO = [
  "        ███████████",
  "       ██",
  "      ██",
  "     ██",
  "    ███████████",
  "   ██",
  "  ██",
  " ██",
  "██████████████████████",
]

const STARTERS = ["help", "rules", "leaderboard"]

const LINKS = [
  ["editactf.tech", "https://www.editactf.tech/"],
  ["writeups", "https://editactfwriteups.vercel.app/"],
  ["github", "https://github.com/EditaCTF"],
  ["discord", "https://discord.gg/ZQuqGUFh83"],
]

type Props = {
  user: string
  team: string
  challenges: string
  theme: Theme
  busy: boolean
  onRun: (command: string) => void
}

export default function Banner({ user, team, challenges, theme, busy, onRun }: Props) {
  const title = `${user}@EditaCTF`
  const facts: [string, React.ReactNode][] = [
    ["Who", "Cybersecurity & CTF collective // SNU Chennai"],
    ["Since", "EditaCTF 1.0, December 2023"],
    ["Team", team],
    ["Challenges", challenges],
    ["Theme", theme.name],
    [
      "Links",
      LINKS.map(([label, href], i) => (
        <span key={href}>
          {i > 0 && " · "}
          <a href={href} target="_blank" rel="noreferrer" className="underline hover:text-term-accent">
            {label}
          </a>
        </span>
      )),
    ],
  ]

  return (
    <div data-testid="banner" className="mb-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-8">
        <pre aria-hidden="true" className="hidden sm:block shrink-0 leading-none select-none">
          {LOGO.map((row, i) => (
            // Fades from one brand colour to the other, top to bottom
            <div key={i} style={{ color: `color-mix(in srgb, var(--base0B) ${(i / (LOGO.length - 1)) * 100}%, var(--base0C))` }}>
              {row}
            </div>
          ))}
        </pre>
        <div className="min-w-0 leading-5">
          <div className="font-bold text-term-accent">{title}</div>
          <div aria-hidden="true" className="text-term-faint">
            {"-".repeat(title.length)}
          </div>
          {facts.map(([key, value]) => (
            <div key={key} className="break-words">
              <span className="font-bold text-term-accent">{key}</span>: {value}
            </div>
          ))}
          <div aria-hidden="true" className="mt-2 w-48">
            {["01234567", "89ABCDEF"].map((row) => (
              <div key={row} className="flex h-3">
                {[...row].map((d) => (
                  <div key={d} className="flex-1" style={{ background: `var(--base0${d})` }} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-4">
        Prefer a regular web page? Use the{" "}
        <a href="/ctfd" className="underline text-term-accent">
          classic CTFd view
        </a>
        .
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span>Or start here:</span>
        {STARTERS.map((command) => (
          <button
            key={command}
            type="button"
            disabled={busy}
            onClick={() => onRun(command)}
            className="cursor-pointer rounded border border-term-border px-2 text-term-accent hover:bg-term-page disabled:cursor-default disabled:opacity-50"
          >
            {command}
          </button>
        ))}
      </div>
      <div className="mt-3 text-xs text-term-muted">Made and maintained by Team Edita @ The SNUC Coding Club</div>
    </div>
  )
}
