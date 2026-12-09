import type React from "react"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { runCli, type CliContext, COMMANDS, commandFlags } from "@/lib/cli"
import { createCtfd, type Account, type ChallengeDetail } from "@/lib/ctfd"
import { buildFs } from "@/lib/fs"
import { renderLine } from "@/lib/render"
import { useLocalStorage } from "@/lib/storage"
import { applyTheme, DEFAULT_THEME, findTheme, THEMES } from "@/lib/theme"
import { isSecretCommand, maskSecret, quoteArg, tokenize } from "@/lib/tokenize"
import { openTunnel, parseBytes, splitLines, type Tunnel, tunnelSlug, tunnelUrl } from "@/lib/tunnel"
import { table } from "table"
import Banner from "@/app/banner"
import { ClosedScreen, ExitDialog } from "@/app/exit"
import { NewsOverlay, useNews } from "@/app/news"

import type { FsNode, ChallengeMeta, TerminalLine } from "@/app/types"

const BANNER: TerminalLine = { type: "banner", text: "" }
const DEFAULT_HOST = "EditaCTF"
const ctfd = createCtfd()

const errorText = (e: unknown) => (e instanceof Error ? e.message : "unknown error")
// Helper function to create tabulated output
function createTable(headers: string[], rows: string[][]): string {
  const data = [headers, ...rows]

  return table(data, {
    columns: headers.map(() => ({ alignment: 'left' }))
  })
}

function joinPath(parts: string[]): string {
  const path = "/" + parts.filter(Boolean).join("/")
  return path.replace(/\/+/g, "/")
}
function splitPath(path: string): string[] {
  if (!path || path === "/") return []
  return path
    .replace(/\/+/g, "/")
    .replace(/^\/|\/$/g, "")
    .split("/")
}
function findNode(root: FsNode, path: string): FsNode | null {
  if (path === "/") return root
  const parts = splitPath(path)
  let cur: FsNode = root
  for (const part of parts) {
    if (cur.type !== "dir" || !cur.children) return null
    const next = cur.children.find((c) => c.name === part)
    if (!next) return null
    cur = next
  }
  return cur
}
function listChildren(node: FsNode | null): string[] {
  if (node?.type !== "dir" || !node.children) return []
  return node.children.map((c) => (c.type === "dir" ? c.name + "/" : c.name))
}
const getCommonPrefix = (arr: string[]) => {
  if (arr.length === 0) return ""
  let prefix = arr[0]
  for (let i = 1; i < arr.length; i++) {
    const s = arr[i]
    let j = 0
    while (j < prefix.length && j < s.length && prefix[j] === s[j]) j++
    prefix = prefix.slice(0, j)
    if (!prefix) break
  }
  return prefix
}

type PaneProps = {
  id: number
  active: boolean // the selected tab
  shown: boolean // selected, and the window not minimized
  home: boolean // the tab that opened the page acts on ?challenge= and ?path=
  cwd: string[]
  setCwd: (cwd: string[]) => void
  shared: Shared
}

function Pane({ id, active, shown, home, cwd, setCwd, shared }: PaneProps) {
  const searchParams = useMemo(() => new URLSearchParams(window.location.search), [])
  const [history, setHistory] = useState<TerminalLine[]>([BANNER])
  const [input, setInput] = useState("")
  const [pending, setPending] = useState(false)
  // Tab completion candidates, shown under the prompt until the next key that changes the line
  const [suggestions, setSuggestions] = useState<string[]>([])
  // Set while a running command waits for a password
  const [secretPrompt, setSecretPrompt] = useState<{ label: string; resolve: (value: string | null) => void } | null>(null)
  const [secret, setSecret] = useState("")
  // Set while `challenge <id> -c` is attached to a container; tail is its unfinished last line
  const [chat, setChat] = useState<{ tunnel: Tunnel; id: string } | null>(null)
  const [sessionTail, setSessionTail] = useState("")
  const [sessionInput, setSessionInput] = useState("")
  const termEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [cmdIndex, setCmdIndex] = useState<number>(-1)
  const {
    account, challenges, fsRoot, detailCache, setDetailCache, setChallengeList, theme, setThemeId, news,
    refreshAll, refreshAccount, sessionChanged, leave, tabCount, closeTab, cmdHistory, setCmdHistory, registerSink,
  } = shared
  // Shared problems (a failed reload) are written into whichever tab is in front
  useEffect(() => registerSink(id, (text) => setHistory((h) => [...h, { type: "system", text }])), [registerSink, id])
  // A tab closed mid-session must not leave the connection open
  const chatRef = useRef<Tunnel | null>(null)
  chatRef.current = chat?.tunnel ?? null
  // The session's unfinished line, such as a prompt. Sending a line takes it into the history.
  const sessionRest = useRef("")
  useEffect(() => () => chatRef.current?.close(), [])
  useEffect(() => {
    if (shown) inputRef.current?.focus()
  }, [shown])

  const displayIdentity = account?.user.name ?? "guest"
  const teamName = account?.team?.name ?? "none"
  const scoreDisplay = account?.team?.score ?? 0
  const solvedCountDisplay = account?.team?.solvedIds.length ?? 0

  const prompt = useMemo(() => {
    const path = joinPath(cwd)
    const user = displayIdentity
    return `${user}@${DEFAULT_HOST}:${path}$`
  }, [cwd, displayIdentity])

  // biome-ignore lint/correctness/useExhaustiveDependencies: new suggestions should scroll into view too
  useEffect(() => {
    // A fresh screen stays at the top, even where the banner is taller than the window
    if (history.every((line) => line.type === "banner" || line.type === "system")) return
    termEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }, [history, suggestions])


  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      // Don't focus if user is selecting text
      const selection = window.getSelection()
      if (selection && selection.toString().length > 0) return

      // Don't focus if click is on a button or interactive element
      const target = e.target as HTMLElement
      if (target.tagName === "BUTTON" || target.tagName === "A" || target.tagName === "INPUT") return

      // Focus the input
      inputRef.current?.focus()
    }

    if (!shown) return
    document.addEventListener("click", handleClick)
    return () => document.removeEventListener("click", handleClick)
  }, [shown])

  const resolvePath = useCallback(
    (argPath?: string) => {
      if (!argPath || argPath.trim() === "") return joinPath(cwd)
      if (argPath.startsWith("/")) return argPath
      const parts = [...cwd]
      for (const seg of argPath.split("/")) {
        if (seg === "" || seg === ".") continue
        if (seg === "..") parts.pop()
        else parts.push(seg)
      }
      return joinPath(parts)
    },
    [cwd],
  )

  const doLs = useCallback(
    (target?: string) => {
      if (!fsRoot) return "Filesystem not loaded."
      const path = resolvePath(target)
      const node = findNode(fsRoot, path)
      if (!node) return `ls: cannot access '${path}': No such file or directory`
      if (node.type === "file") return node.name
      const names = listChildren(node)
      const colored = names
        .map((n) => {
          if (n.endsWith("/")) return `<span class="text-term-dir">${n}</span>`
          if (n.endsWith(".json")) return `<span class="text-term-data">${n}</span>`
          if (n.endsWith(".txt") || n.endsWith(".md")) return `<span class="text-term-doc">${n}</span>`
          return n
        })
        .join("  ")
      return colored
    },
    [fsRoot, resolvePath],
  )

  const doCd = useCallback(
    (target?: string) => {
      if (!target) {
        setCwd([])
        return ""
      }
      if (!fsRoot) return "Filesystem not loaded."
      const nextPath = target === "~" ? "/" : resolvePath(target)
      const node = findNode(fsRoot, nextPath)
      if (!node) return `cd: no such file or directory: ${target}`
      if (node.type !== "dir") return `cd: not a directory: ${target}`
      setCwd(splitPath(nextPath))
      return ""
    },
    [fsRoot, resolvePath, setCwd],
  )

  const doClear = useCallback(() => {
    setHistory([])
    return ""
  }, [])

  const doFetch = useCallback(() => {
    setHistory((h) => [...h, BANNER])
    return ""
  }, [])

  // Another tab is left to go to, so only this one closes, without asking
  const doExit = useCallback(async () => {
    if (tabCount > 1) {
      closeTab(id)
      return ""
    }
    return (await leave()) ? "" : "exit: cancelled"
  }, [tabCount, closeTab, id, leave])

  const openNews = news.setOpen
  const doNews = useCallback(() => {
    openNews(true)
    return ""
  }, [openNews])

  const doDate = useCallback(() => new Date().toString(), [])

  const doPwd = useCallback(() => joinPath(cwd), [cwd])

  const doRules = useCallback(async () => {
    const res = await fetch("/rules.txt")
    return res.ok ? await res.text() : "rules: unavailable"
  }, [])

  const doLeaderboard = useCallback(async (format?: string) => {
    try {
      const leaderboard = await ctfd.leaderboard()
      if (format?.includes("--json")) return JSON.stringify({ leaderboard })
      if (leaderboard.length === 0) return "No teams on the leaderboard yet!"
      return createTable(
        ["Rank", "Team", "Score"],
        leaderboard.map((r) => [String(r.rank), r.team, String(r.score)]),
      )
    } catch (e) {
      return `leaderboard: ${errorText(e)}`
    }
  }, [])

  const doTeams = useCallback(async (format?: string) => {
    try {
      const teams = await ctfd.teams()
      if (format?.includes("--json")) return JSON.stringify({ teams })
      if (teams.length === 0) return "No teams created yet!\n\nCreate a team: team create <name>"
      return createTable(
        ["Team", "Score"],
        teams.map((t) => [t.name, t.score === null ? "-" : String(t.score)]),
      )
    } catch (e) {
      return `teams: ${errorText(e)}`
    }
  }, [])

  const doChallenges = useCallback(
    async (opts: { filter?: string; all?: boolean; json?: boolean }) => {
      // Fetched again each time, so that team mates' solves show up
      let current = challenges
      let warning = ""
      try {
        current = await ctfd.listChallenges()
        setChallengeList(current)
      } catch (e) {
        // show what was loaded before, but say why it is old
        if (current.length === 0 || opts.json) return `challenges: ${errorText(e)}`
        warning = `challenges: ${errorText(e)} Showing the last list loaded.\n\n`
      }
      if (current.length === 0) return "No challenges available."

      const filter = opts.all ? undefined : opts.filter || undefined
      const outputJson = Boolean(opts.json)

      let list = current
      if (filter) {
        const f = filter.toLowerCase()
        list = current.filter(
          (c) =>
            c.category.toLowerCase().includes(f) || c.id.toLowerCase().includes(f) || c.name.toLowerCase().includes(f),
        )
      }

      if (list.length === 0) {
        return `No challenges found matching '${filter}'.`
      }

      // Output as JSON if requested
      if (outputJson) {
        return JSON.stringify({ challenges: list, total: list.length })
      }

      const headers = ["ID", "Name", "Category", "Points", "Difficulty", "Solved"]
      const rows = list.map((c) => [
        c.id,
        c.name,
        c.category,
        String(c.points),
        c.difficulty,
        c.solved ? "yes" : "",
      ])

      const output = createTable(headers, rows)
      const summary = filter
        ? `\nShowing ${list.length} challenge(s) matching '${filter}'`
        : `\nTotal: ${list.length} challenge(s)`
      const solved = account?.team ? `, ${list.filter((c) => c.solved).length} solved by your team` : ""

      return warning + output + summary + solved
    },
    [challenges, account, setChallengeList],
  )

  const fetchDetail = useCallback(
    async (c: ChallengeMeta, forceRefresh = false) => {
      if (!forceRefresh && detailCache[c.id]) return detailCache[c.id]
      const detail = await ctfd.getChallenge(c.ctfdId)
      setDetailCache((cache) => ({ ...cache, [c.id]: detail }))
      return detail
    },
    [detailCache, setDetailCache],
  )

  const formatDetail = useCallback((c: ChallengeMeta, d: ChallengeDetail) => {
    return [
      `ID: ${c.id}`,
      `Name: ${d.name}`,
      ...(c.solved ? ["Status: ✓ solved by your team"] : []),
      `Category: ${d.category}    Points: ${d.points}    Difficulty: ${c.difficulty}`,
      "",
      "Description:",
      d.description,
      ...(d.connectionInfo ? ["", "Connect:", d.connectionInfo] : []),
      "",
      "Files:",
      ...(d.files.length ? d.files.map((f) => ` - ${f}`) : [" (none)"]),
      "",
      `Hints: ${d.hints.length ? `${d.hints.length} (challenge ${c.id} -i)` : "none"}`,
      `Submit: challenge ${c.id} -s editaCTF{flag}`,
    ].join("\n")
  }, [])

  // Free hints are unlocked on request; paid ones need an explicit --unlock.
  const showHints = useCallback(
    async (c: ChallengeMeta, spend: boolean) => {
      const { hints } = await fetchDetail(c, true)
      if (!hints.length) return `No hint available for ${c.id}`
      const lines: string[] = []
      for (const [i, hint] of hints.entries()) {
        let content = hint.content ?? (await ctfd.readHint(hint.id))
        if (content === null && (hint.cost === 0 || spend)) {
          await ctfd.unlockHint(hint.id)
          content = await ctfd.readHint(hint.id)
        }
        lines.push(
          content !== null
            ? `Hint ${i + 1}: ${content}`
            : `Hint ${i + 1}: locked, costs ${hint.cost} points. Run 'challenge ${c.id} -i --unlock' to buy all locked hints.`,
        )
      }
      return lines.join("\n")
    },
    [fetchDetail],
  )

  // Contents of the virtual files; only fetched data that rarely changes is cached.
  const fetchFileContent = useCallback(
    async (node: FsNode, forceRefresh = false): Promise<string> => {
      const source = node.source
      if (!source) return `cat: ${node.name}: No content`
      if (source.kind === "rules") return doRules()
      if (source.kind === "leaderboard") return doLeaderboard("--json")
      if (source.kind === "teams") return doTeams("--json")
      const c = challenges.find((x) => x.id === source.id)
      if (!c) return `cat: ${node.name}: No such challenge`
      if (source.kind === "hints") return `Run 'challenge ${c.id} -i' to reveal hints.`
      if (source.kind === "challenge") return formatDetail(c, await fetchDetail(c, forceRefresh))
      return [
        `# ${c.name}`,
        "",
        `ID: ${c.id}`,
        `Category: ${c.category}`,
        `Points: ${c.points}`,
        `Difficulty: ${c.difficulty}`,
        "",
        `Use 'challenge ${c.id}' to view full details and files.`,
        `Use 'challenge ${c.id} -i' to reveal a hint.`,
        `Submit with: challenge ${c.id} -s editaCTF{your_flag_here}`,
      ].join("\n")
    },
    [challenges, doRules, doLeaderboard, doTeams, fetchDetail, formatDetail],
  )

  const doCat = useCallback(
    async (target?: string, opts?: { refresh?: boolean }) => {
      if (!target) return "cat: missing file operand"
      if (!fsRoot) return "Filesystem not loaded."
      const path = resolvePath(target)
      const node = findNode(fsRoot, path)
      if (!node) return `cat: ${target}: No such file or directory`
      if (node.type !== "file") return `cat: ${target}: Is a directory`
      try {
        const txt = await fetchFileContent(node, opts?.refresh)
        return txt
      } catch (e) {
        return `cat: ${target}: ${errorText(e)}`
      }
    },
    [fsRoot, resolvePath, fetchFileContent],
  )
  // Example: add a command to refresh file content (live update)
  // Usage: cat <file> --refresh
  // Already supported via doCat(target, { refresh: true })

  const doOpen = useCallback(async (target?: string) => doCat(target), [doCat])

  const doSubmit = useCallback(
    async (c: ChallengeMeta, flag: string) => {
      if (!account) return "Log in to submit flags: auth login <name-or-email>"
      if (!account.team) return "Join a team to submit flags: team create <name>  or  team join <name>"
      try {
        const { status, message } = await ctfd.attempt(c.ctfdId, flag)
        if (status === "correct") {
          await refreshAll()
          return `Correct! +${c.points} points to your team.`
        }
        if (status === "already_solved") return "Your team has already solved this challenge."
        return message || `Submission ${status}.`
      } catch (e) {
        return `Flag submission failed: ${errorText(e)}`
      }
    },
    [account, refreshAll],
  )

  const doConnect = useCallback(
    async (c: ChallengeMeta) => {
      const slug = tunnelSlug((await fetchDetail(c)).connectionInfo)
      if (!slug) return `challenge: '${c.id}' has no container to connect to`
      return await new Promise<string>((resolve) => {
        sessionRest.current = ""
        const print = (...lines: string[]) => setHistory((h) => [...h, ...lines.map((text) => ({ type: "output" as const, text }))])
        const tunnel = openTunnel(tunnelUrl(slug, window.location), {
          open: () => {
            setChat({ tunnel, id: c.id })
            print(`Connected to ${c.id}. Enter sends a line, Shift-Enter sends raw bytes (\\x41) with no newline; Ctrl-C or Ctrl-D disconnects.`)
          },
          text: (chunk) => {
            const split = splitLines(sessionRest.current, chunk)
            let rest = split.rest
            // A prompt that never ends its line must not grow without bound.
            if (rest.length > 4096) {
              split.lines.push(rest)
              rest = ""
            }
            if (split.lines.length) print(split.lines.join("\n"))
            sessionRest.current = rest
            setSessionTail(rest)
          },
          close: (reason) => {
            setChat(null)
            setSessionTail("")
            setSessionInput("")
            resolve([sessionRest.current, `Disconnected: ${reason}`].filter(Boolean).join("\n"))
          },
        })
      })
    },
    [fetchDetail],
  )

  // What was typed moves into the history, together with the prompt it answered
  const echoSessionInput = () => {
    setHistory((h) => [...h, { type: "input", text: `${sessionTail}${sessionInput}` }])
    setSessionInput("")
    setSessionTail("")
    sessionRest.current = ""
  }

  const sendSessionBytes = () => {
    if (!chat || !sessionInput) return
    const bytes = parseBytes(sessionInput)
    if (!bytes) {
      // the input stays, to be corrected
      setHistory((h) => [...h, { type: "system", text: "Not sent: use \\xNN, \\n, \\r, \\t, \\0 or \\\\ after a backslash." }])
      return
    }
    echoSessionInput()
    chat.tunnel.sendBytes(bytes)
  }

  const handleSessionKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!chat) return
    if (e.key === "Enter") {
      e.preventDefault()
      if (e.shiftKey) return sendSessionBytes()
      echoSessionInput()
      chat.tunnel.send(sessionInput)
    } else if ((e.key === "c" || e.key === "d") && e.ctrlKey) {
      e.preventDefault()
      chat.tunnel.close()
    }
  }

  const doChallenge = useCallback(
    async (id?: string, opts?: { hint?: boolean; submit?: string; unlock?: boolean; connect?: boolean }) => {
      if (!id) return "challenge: missing challenge id"
      const c = challenges.find((x) => x.id === id)
      if (!c) return `challenge: '${id}' not found`
      if (opts?.submit) return await doSubmit(c, opts.submit)
      try {
        if (opts?.connect) return await doConnect(c)
        if (opts?.hint) return await showHints(c, Boolean(opts.unlock))
        return formatDetail(c, await fetchDetail(c))
      } catch (e) {
        return `challenge: ${errorText(e)}`
      }
    },
    [challenges, doSubmit, doConnect, showHints, formatDetail, fetchDetail],
  )

  const [initialNavDone, setInitialNavDone] = useState(!home)

  useEffect(() => {
    if (initialNavDone || !challenges.length || !fsRoot) return

    const pathParam = searchParams.get("path")
    const challengeParam = searchParams.get("challenge") || searchParams.get("id")

    if (challengeParam) {
      const challenge = challenges.find((c) => c.id === challengeParam)
      if (challenge) {
        const newPath = `/challenges/${challenge.category}/${challenge.id}`
        setCwd(splitPath(newPath))
        doChallenge(challenge.id).then((output) => {
          setHistory((h) => [
            ...h,
            { type: "input", text: `challenge ${challenge.id}` },
            { type: "output", text: output },
          ])
        })
        setInitialNavDone(true)
        return
      }
    }

    if (pathParam) {
      setCwd(splitPath(pathParam))
      setInitialNavDone(true)
    }
  }, [challenges, fsRoot, searchParams, initialNavDone, doChallenge, setCwd])

  // Resolves to null if the user cancels or enters nothing.
  const askPassword = useCallback(
    (label: string) => new Promise<string | null>((resolve) => setSecretPrompt({ label, resolve })),
    [],
  )

  // For passwords being set: ask twice, since a typo cannot be seen.
  const askNewPassword = useCallback(
    async (label: string) => {
      const first = await askPassword(`${label}:`)
      if (first === null) return { error: "cancelled" }
      const second = await askPassword(`Confirm ${label.toLowerCase()}:`)
      if (second === null) return { error: "cancelled" }
      return first === second ? { password: first } : { error: "passwords do not match" }
    },
    [askPassword],
  )

  const answerSecret = (value: string | null) => {
    if (!secretPrompt) return
    // A fixed-width mask, so the length is not shown either
    setHistory((h) => [...h, { type: "input", text: `${secretPrompt.label} ${value ? "********" : "^C"}` }])
    setSecret("")
    setSecretPrompt(null)
    secretPrompt.resolve(value || null)
  }

  const handleSecretKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      answerSecret(secret)
    } else if (e.key === "Escape" || (e.key === "c" && e.ctrlKey)) {
      e.preventDefault()
      answerSecret(null)
    }
  }

  // Team management
  const doTeam = useCallback(
    async (action?: string, name?: string) => {
      if (!account) return "team: please 'auth login' first."
      if (!action || action === "show") {
        const team = account.team
        if (!team) return "You are not on a team.\n\n  team create <name>\n  team join <name>"
        return [
          `Team: ${team.name}`,
          `Score: ${team.score ?? "-"}`,
          `Solved: ${team.solvedIds.length}`,
          `Members: ${team.members.join(", ")}`,
        ].join("\n")
      }
      if (action !== "create" && action !== "join") return `team: unknown action '${action}'`
      if (!name) return `team ${action}: usage: team ${action} <name>`
      if (account.team) return `team ${action}: you are already on team '${account.team.name}'`
      let password: string
      if (action === "create") {
        const answer = await askNewPassword("Team password")
        if (answer.password === undefined) return `team create: ${answer.error}`
        password = answer.password
      } else {
        const answer = await askPassword("Team password:")
        if (answer === null) return "team join: cancelled"
        password = answer
      }
      try {
        await (action === "create" ? ctfd.createTeam(name, password) : ctfd.joinTeam(name, password))
      } catch (e) {
        return `team ${action}: ${errorText(e)}`
      }
      await sessionChanged()
      return action === "create" ? `Team '${name}' created and joined!` : `Joined team '${name}'!`
    },
    [account, sessionChanged, askPassword, askNewPassword],
  )

  // Profile management (display name)
  const doProfile = useCallback(
    async (action?: string, ...rest: string[]) => {
      if (!account) return "profile: please 'auth login' first."
      if (!action || action === "show") {
        return [
          `Display Name: ${account.user.name}`,
          `Email: ${account.user.email}`,
          `Team: ${teamName}`,
          "",
          "Change name with: profile name <display_name>",
        ].join("\n")
      }
      if (action !== "name") return `profile: unknown action '${action}'`
      const displayName = rest.join(" ").trim()
      if (!displayName) return "profile name: usage: profile name <display_name>"
      try {
        await ctfd.setName(displayName)
      } catch (e) {
        return `profile name: ${errorText(e)}`
      }
      await refreshAccount()
      return `Display name updated to '${displayName}'.`
    },
    [account, teamName, refreshAccount],
  )

  const doAuth = useCallback(
    async (action: string, ...args: (string | undefined)[]) => {
      try {
        if (action === "register") {
          const [name, email] = args
          if (!name || !email) return "auth register: usage: auth register <name> <email>"
          const answer = await askNewPassword("Password")
          if (answer.password === undefined) return `auth register: ${answer.error}`
          await ctfd.register(name, email, answer.password)
          await sessionChanged()
          return "Registered and logged in. Next: team create <name>  or  team join <name>"
        }
        if (action === "login") {
          const [who] = args
          if (!who) return "auth login: usage: auth login <name-or-email>"
          const password = await askPassword("Password:")
          if (password === null) return "auth login: cancelled"
          await ctfd.login(who, password)
          await sessionChanged()
          return "Logged in."
        }
        if (action === "logout") {
          await ctfd.logout()
          await sessionChanged()
          return "Logged out."
        }
      } catch (e) {
        return `auth ${action}: ${errorText(e)}`
      }
      if (action === "me") {
        if (!account) return "me: not logged in"
        return `User: ${account.user.name} (${account.user.email})\nTeam: ${teamName}\nUser ID: ${account.user.id}`
      }
      return "auth: unknown action. Use: auth register|login|logout|me"
    },
    [account, teamName, sessionChanged, askPassword, askNewPassword],
  )

  const doTheme = useCallback(
    (id?: string) => {
      if (!id || id === "list") {
        const widest = Math.max(...THEMES.map((t) => t.id.length))
        return [
          "Themes (* is current):",
          "",
          ...THEMES.map((t) => `${t.id === theme.id ? "*" : " "} ${t.id.padEnd(widest)}  ${t.name} (${t.variant})`),
          "",
          "Switch with: theme <name>",
        ].join("\n")
      }
      const next = findTheme(id)
      if (!next) return `theme: unknown theme '${id}'. Run 'theme' to list them.`
      setThemeId(next.id)
      return `Theme set to ${next.name}.`
    },
    [theme, setThemeId],
  )

  const doExport = useCallback(() => {
    const rows = account
      ? [
          ["User", account.user.name],
          ["Team", teamName],
          ["Team Score", String(scoreDisplay)],
          ["Team Solves", String(solvedCountDisplay)],
        ]
      : [["User", "guest"]]
    return createTable(["Field", "Value"], rows)
  }, [account, teamName, scoreDisplay, solvedCountDisplay])

  // Autocomplete helpers
  const getPathCandidates = useCallback(
    (prefix: string) => {
      if (!fsRoot) return []

      // Determine the base directory and the partial name to match
      let basePath: string
      let partialName: string

      if (prefix.startsWith('/')) {
        // Absolute path
        const lastSlash = prefix.lastIndexOf('/')
        basePath = lastSlash === 0 ? '/' : prefix.substring(0, lastSlash)
        partialName = prefix.substring(lastSlash + 1)
      } else if (prefix.includes('/')) {
        // Relative path with subdirectories
        const lastSlash = prefix.lastIndexOf('/')
        const relativePath = prefix.substring(0, lastSlash)
        partialName = prefix.substring(lastSlash + 1)

        // Resolve relative path from current directory
        basePath = resolvePath(relativePath)
      } else {
        // Simple name in current directory
        basePath = joinPath(cwd)
        partialName = prefix
      }

      const baseNode = findNode(fsRoot, basePath)
      if (!baseNode) return []

      const names = listChildren(baseNode)
      const matches = names.filter((n) => n.startsWith(partialName))

      // For relative/absolute paths, prepend the directory path
      if (prefix.includes('/')) {
        const dirPrefix = prefix.substring(0, prefix.lastIndexOf('/') + 1)
        return matches.map((n) => dirPrefix + n)
      }

      return matches
    },
    [cwd, fsRoot, resolvePath],
  )
  const getChallengeCandidates = useCallback(
    (prefix: string) => {
      return challenges.map((c) => c.id).filter((id) => id.startsWith(prefix))
    },
    [challenges],
  )
  const getCommandCandidates = useCallback((prefix: string) => {
    return COMMANDS.filter((c) => c.startsWith(prefix))
  }, [])

  // Returns the new input line and any candidates to list. Completion only ever
  // extends the line: whatever precedes the word being completed is kept as typed.
  const completeInput = useCallback((): { value?: string; suggestions?: string[] } => {
    const text = input
    const { tokens, unterminated } = tokenize(text)
    const parts = tokens.map((t) => t.value)
    const endsWithSpace = !unterminated && /\s$/.test(text)
    // Position of the word under the cursor; 0 is the command
    const position = endsWithSpace ? parts.length : Math.max(0, parts.length - 1)
    const word = endsWithSpace ? "" : (parts[position] ?? "")
    const head = endsWithSpace || !parts.length ? text : text.slice(0, tokens[position].start)
    const cmd = parts[0]
    const subcommands = (subs: string[]) => (position === 1 ? subs.filter((s) => s.startsWith(word)) : [])
    let cands: string[] = []

    if (position === 0) {
      // Commands first, then challenge IDs once something has been typed
      cands = [...getCommandCandidates(word), ...(word ? getChallengeCandidates(word) : [])]
    } else if (word.startsWith("-")) {
      cands = commandFlags(cmd).filter((f) => f.startsWith(word))
    } else if (["ls", "cd", "cat", "open"].includes(cmd)) {
      cands = getPathCandidates(word)
    } else if (cmd === "challenge") {
      cands = getChallengeCandidates(word)
    } else if (cmd === "help") {
      cands = getCommandCandidates(word)
    } else if (cmd === "theme") {
      cands = subcommands(THEMES.map((t) => t.id))
    } else if (cmd === "team") {
      cands = subcommands(["create", "join", "show"])
    } else if (cmd === "auth") {
      cands = subcommands(["register", "login", "logout", "me"])
    } else if (cmd === "profile") {
      cands = subcommands(["name", "show"])
    }

    if (cands.length === 0) return {}
    if (cands.length === 1) return { value: head + quoteArg(cands[0]) + " " }
    const prefix = getCommonPrefix(cands)
    // Leave the quote open so the next Tab continues inside it.
    return { value: prefix.length > word.length ? head + quoteArg(prefix, false) : undefined, suggestions: cands }
  }, [getChallengeCandidates, getCommandCandidates, getPathCandidates, input])

  const handleCommand = useCallback(
    async (raw: string) => {
      const line = raw.trim()
      if (!line) return
      setPending(true)

      setHistory((h) => [...h, { type: "input", text: `${prompt} ${maskSecret(line)}` }])
      setCmdHistory((h) => {
        const safe = h.filter((l) => !isSecretCommand(l))
        if (isSecretCommand(line) || safe[safe.length - 1] === line) return safe
        return [...safe, line].slice(-200)
      })
      setCmdIndex(-1)

      let out = ""
      try {
        const cliContext: CliContext = {
          doDate,
          doLs,
          doChallenge,
          doChallenges,
          doClear,
          doCd,
          doCat,
          doExport,
          doPwd,
          doWhoami: () => displayIdentity,
          doOpen,
          doRules,
          doLeaderboard,
          doTeams,
          doReload: async () => {
            await Promise.all([refreshAll(), news.refresh()])
            return "Reloaded CTF data."
          },
          doTeam,
          doProfile,
          doAuth,
          doTheme,
          doFetch,
          doExit,
          doNews,
        }
        out = await runCli(line, cliContext)
      } catch {
        out = "Error executing command."
      }

      if (out) {
        setHistory((h) => [...h, { type: "output", text: out }])
      }
      setPending(false)
    },
    [
      prompt,
      doLs,
      doCd,
      doPwd,
      doCat,
      doOpen,
      doRules,
      doLeaderboard,
      doTeams,
      doChallenges,
      doChallenge,
      doClear,
      doDate,
      doTeam,
      doProfile,
      doAuth,
      doTheme,
      doFetch,
      doExit,
      doNews,
      doExport,
      refreshAll,
      news.refresh,
      displayIdentity,
      setCmdHistory,
    ],
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (["Enter", "Escape", "ArrowUp", "ArrowDown"].includes(e.key)) setSuggestions([])
    if (e.key === "Enter") {
      // Otherwise the same keystroke can go on to press a button the command focuses
      e.preventDefault()
      const val = input
      setInput("")
      handleCommand(val)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      const nextIndex = cmdIndex < 0 ? cmdHistory.length - 1 : Math.max(0, cmdIndex - 1)
      if (cmdHistory[nextIndex] !== undefined) {
        setCmdIndex(nextIndex)
        setInput(cmdHistory[nextIndex])
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      const nextIndex = cmdIndex >= cmdHistory.length - 1 ? -1 : cmdIndex + 1
      setCmdIndex(nextIndex)
      setInput(nextIndex === -1 ? "" : (cmdHistory[nextIndex] ?? ""))
    } else if (e.key === "Tab") {
      e.preventDefault()
      const result = completeInput()
      setSuggestions(result.suggestions ?? [])
      if (result.value !== undefined) setInput(result.value)
    } else if (e.key === "c" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      setHistory((h) => [...h, { type: "output", text: "" }])
      setSuggestions([])
      setInput("")
    }
  }

  const categories = new Set(challenges.map((c) => c.category)).size
  const challengeSummary = challenges.length
    ? `${challenges.length} in ${categories} ${categories === 1 ? "category" : "categories"}`
    : account
      ? "none yet"
      : "log in to see"

  return (
    <div className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"} role="tabpanel" id={`tab-${id}`}>
      <div className="relative flex min-h-0 flex-1 flex-col">
            <section
              className="min-h-0 flex-1 overflow-auto px-3 py-3 font-mono text-sm leading-6 select-text"
              aria-live="polite"
              style={{ userSelect: "text", WebkitUserSelect: "text" }}
            >
              {history.map((line, i) => {
                if (line.type === "banner") {
                  return (
                    <Banner
                      key={i}
                      user={displayIdentity}
                      team={account ? teamName : "log in to see"}
                      challenges={challengeSummary}
                      theme={theme}
                      busy={pending}
                      onRun={handleCommand}
                    />
                  )
                }
                const isTable = /[┌┐└┘├┤┬┴┼─│]/.test(line.text)
                return (
                  <div key={i} className={line.type === "input" ? "text-term-accent" : "text-term-fg"}>
                    {isTable ? (
                      <pre className="font-mono whitespace-pre">{line.text}</pre>
                    ) : (
                      line.text.split("\n").map((t, idx) => (
                        <div key={idx} className="whitespace-pre-wrap break-words">
                          {t ? renderLine(t) : "\u00A0"}
                        </div>
                      ))
                    )}
                  </div>
                )
              })}
              {chat ? (
                <div className="flex items-center gap-2">
                  {sessionTail && <span className="whitespace-pre text-term-fg">{sessionTail}</span>}
                  <input
                    key="session"
                    ref={inputRef}
                    aria-label={`Session with ${chat.id}`}
                    autoComplete="off"
                    className="flex-1 bg-transparent outline-none border-none text-term-bright placeholder:text-term-faint caret-term-accent"
                    value={sessionInput}
                    onChange={(e) => setSessionInput(e.target.value)}
                    onKeyDown={handleSessionKeyDown}
                    placeholder="Enter sends a line, Shift-Enter sends bytes (\x41), Ctrl-C disconnects"
                    autoFocus
                  />
                  <button
                    type="button"
                    className="shrink-0 border border-term-faint px-2 text-term-fg hover:text-term-bright"
                    title="Send as raw bytes, without a newline (Shift-Enter)"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={sendSessionBytes}
                  >
                    Send bytes
                  </button>
                </div>
              ) : secretPrompt ? (
                <div className="flex items-center gap-2">
                  <span className="text-term-accent">{secretPrompt.label}</span>
                  <input
                    key="secret"
                    ref={inputRef}
                    type="password"
                    aria-label={secretPrompt.label}
                    autoComplete="off"
                    className="flex-1 bg-transparent outline-none border-none text-term-bright placeholder:text-term-faint caret-term-accent"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    onKeyDown={handleSecretKeyDown}
                    placeholder="Enter to submit, Esc to cancel"
                    autoFocus
                  />
                </div>
              ) : !pending ? (
                <div className="flex items-center gap-2">
                  <span className="text-term-accent">{prompt}</span>
                  <input
                    key="command"
                    ref={inputRef}
                    aria-label="Terminal input"
                    className="flex-1 bg-transparent outline-none border-none text-term-bright placeholder:text-term-faint caret-term-accent"
                    value={input}
                    onChange={(e) => {
                      setSuggestions([])
                      setInput(e.target.value)
                    }}
                    onKeyDown={handleKeyDown}
                    placeholder="type a command"
                    autoFocus
                  />
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-term-muted animate-pulse">...</span>
                </div>
              )}
              {!pending && suggestions.length > 0 && (
                <div data-testid="suggestions" className="whitespace-pre-wrap break-words text-term-muted">
                  {suggestions.join("  ")}
                </div>
              )}
              <div ref={termEndRef} />
            </section>
      </div>
    </div>
  )
}

type Shared = {
  account: Account | null
  challenges: ChallengeMeta[]
  fsRoot: FsNode | null
  detailCache: Record<string, ChallengeDetail>
  setDetailCache: React.Dispatch<React.SetStateAction<Record<string, ChallengeDetail>>>
  setChallengeList: (list: ChallengeMeta[]) => void
  theme: ReturnType<typeof findTheme> & object
  setThemeId: (id: string) => void
  news: ReturnType<typeof useNews>
  refreshAll: () => Promise<void>
  refreshAccount: () => Promise<void>
  sessionChanged: () => Promise<void>
  leave: () => Promise<boolean> // asks first; true once the terminal has been closed
  tabCount: number
  closeTab: (id: number) => void
  cmdHistory: string[]
  setCmdHistory: React.Dispatch<React.SetStateAction<string[]>>
  registerSink: (tab: number, write: (text: string) => void) => () => void
}

const MAX_TABS = 8

// What every tab shares: the signed-in account, the challenges, the theme and the news.
// Each tab has its own history, working directory and connection.
export default function Terminal() {
  const [now, setNow] = useState(() => new Date())
  const [closed, setClosed] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const [maximized, setMaximized] = useState(false)
  // Set while `exit`, or the close button, waits for confirmation
  const [exitPrompt, setExitPrompt] = useState<{ resolve: (leave: boolean) => void } | null>(null)
  const leave = useCallback(async () => {
    const yes = await new Promise<boolean>((resolve) => setExitPrompt({ resolve }))
    setExitPrompt(null)
    if (!yes) return false
    // Browsers only honour this for tabs a script opened; otherwise show the closed screen
    window.close()
    setClosed(true)
    return true
  }, [])
  const [newsSeen, setNewsSeen] = useLocalStorage<number>("edita-ctf:news-seen", 0)
  const [fsRoot, setFsRoot] = useState<FsNode | null>(null)
  const [challenges, setChallenges] = useState<ChallengeMeta[]>([])
  const [detailCache, setDetailCache] = useState<Record<string, ChallengeDetail>>({})
  const [cmdHistory, setCmdHistory] = useLocalStorage<string[]>("edita-ctf:cmd-history", [])
  const [themeId, setThemeId] = useLocalStorage<string>("edita-ctf:theme", DEFAULT_THEME)
  // A stored theme may since have been removed
  const theme = findTheme(themeId) ?? THEMES[0]
  useLayoutEffect(() => applyTheme(theme), [theme])
  // null while logged out; CTFd's session cookie is the source of truth
  const [account, setAccount] = useState<Account | null>(null)
  const news = useNews(ctfd, account?.user.id ?? null, newsSeen, setNewsSeen)

  // Tabs: the first one, which opened the page, keeps its working directory across reloads
  const [tabs, setTabs] = useState([1])
  const [activeTab, setActiveTab] = useState(1)
  const nextTab = useRef(2)
  const [homeCwd, setHomeCwd] = useLocalStorage<string[]>("edita-ctf:cwd", [])
  const [otherCwds, setOtherCwds] = useState<Record<number, string[]>>({})
  const cwdOf = (id: number) => (id === 1 ? homeCwd : (otherCwds[id] ?? []))
  const setCwdOf = (id: number) => (cwd: string[]) =>
    id === 1 ? setHomeCwd(cwd) : setOtherCwds((all) => ({ ...all, [id]: cwd }))

  const openTab = useCallback(() => {
    if (tabs.length >= MAX_TABS) return
    const id = nextTab.current++
    setOtherCwds((all) => ({ ...all, [id]: [...(activeTab === 1 ? homeCwd : (all[activeTab] ?? []))] }))
    setTabs((t) => [...t, id])
    setActiveTab(id)
  }, [tabs.length, activeTab, homeCwd])

  const closeTab = useCallback(
    (id: number) => {
      if (tabs.length < 2) return
      const at = tabs.indexOf(id)
      const rest = tabs.filter((t) => t !== id)
      setTabs(rest)
      setOtherCwds(({ [id]: _gone, ...others }) => others)
      if (id === activeTab) setActiveTab(rest[Math.min(at, rest.length - 1)])
    },
    [tabs, activeTab],
  )

  // Browsers keep Ctrl-T and Ctrl-W for themselves, so these use Alt.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || closed) return
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1]
      if (e.code === "KeyT") openTab()
      else if (e.code === "KeyW") closeTab(activeTab)
      else if (digit && tabs[Number(digit) - 1] !== undefined) setActiveTab(tabs[Number(digit) - 1])
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [openTab, closeTab, activeTab, tabs, closed])

  // Errors are written into the tab in front
  const sinks = useRef(new Map<number, (text: string) => void>())
  const frontTab = useRef(activeTab)
  frontTab.current = activeTab
  const registerSink = useCallback((tab: number, write: (text: string) => void) => {
    sinks.current.set(tab, write)
    return () => {
      sinks.current.delete(tab)
    }
  }, [])
  const notify = useCallback((text: string) => sinks.current.get(frontTab.current)?.(text), [])

  const setChallengeList = useCallback((list: ChallengeMeta[]) => {
    setChallenges(list)
    setFsRoot(buildFs(list))
  }, [])

  const reloadData = useCallback(async () => {
    setDetailCache({})
    try {
      setChallengeList(await ctfd.listChallenges())
    } catch (e) {
      setChallengeList([])
      notify(`Challenges unavailable: ${errorText(e)}`)
    }
  }, [notify, setChallengeList])

  const [ctfName, setCtfName] = useState(DEFAULT_HOST)
  useEffect(() => {
    ctfd
      .ctfName()
      .then((name) => name && setCtfName(name))
      .catch(() => {})
  }, [])

  const refreshAccount = useCallback(async () => {
    try {
      setAccount(await ctfd.account())
    } catch (e) {
      setAccount(null)
      notify(`Account unavailable: ${errorText(e)}`)
    }
  }, [notify])

  // Login, logout and team changes all alter what CTFd lets us see.
  const refreshAll = useCallback(async () => {
    await refreshAccount()
    await reloadData()
  }, [refreshAccount, reloadData])

  // Logging in or out, or changing team, applies to every browser tab: they share a cookie
  const session = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    if (typeof BroadcastChannel !== "function") return
    const channel = new BroadcastChannel("edita-ctf:session")
    channel.onmessage = () => refreshAll()
    session.current = channel
    return () => channel.close()
  }, [refreshAll])
  const sessionChanged = useCallback(async () => {
    session.current?.postMessage("changed")
    await refreshAll()
  }, [refreshAll])

  // Load initial data on mount
  useEffect(() => {
    refreshAll()
  }, [refreshAll])

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10_000)
    return () => clearInterval(timer)
  }, [])

  const displayIdentity = account?.user.name ?? "guest"
  const teamName = account?.team?.name ?? "none"
  const scoreDisplay = account?.team?.score ?? 0
  const solvedCountDisplay = account?.team?.solvedIds.length ?? 0

  const shared: Shared = {
    account, challenges, fsRoot, detailCache, setDetailCache, setChallengeList, theme, setThemeId, news,
    refreshAll, refreshAccount, sessionChanged, leave, tabCount: tabs.length, closeTab, cmdHistory, setCmdHistory, registerSink,
  }

  const tabButton = "cursor-pointer px-3 py-1.5 hover:text-term-accent"
  const windowButton = "h-3 w-3 cursor-pointer rounded-full hover:opacity-70"

  // Leaving closes every tab, and their connections with them
  if (closed) return <ClosedScreen onReopen={() => setClosed(false)} />

  return (
    <>
      <main className={`backdrop flex min-h-[100dvh] items-center justify-center text-term-fg ${maximized ? "" : "px-2 py-2 md:px-4 md:py-6"}`}>
        <div className={`w-full ${maximized ? "" : "max-w-[83rem]"}`}>
          <div
            className={`flex flex-col overflow-hidden border border-term-border bg-term-bg shadow-xl shadow-black/30 ${
              maximized
                ? "h-[100dvh] rounded-none border-0"
                : minimized
                  ? "rounded-lg"
                  : "h-[calc(100dvh-1rem)] rounded-lg md:h-[min(calc(100dvh-3rem),60rem)]"
            }`}
            role="region"
            aria-label="EditaCTF terminal"
          >
            <div className="flex items-stretch border-b border-term-border text-xs text-term-muted">
              <div role="tablist" aria-label="Terminals" className="flex min-w-0 items-stretch overflow-x-auto">
              {tabs.map((id, n) => {
                const dir = cwdOf(id).slice(-1)[0] ?? "/"
                const current = id === activeTab
                return (
                  <div key={id} className={`flex items-stretch border-r border-term-border ${current ? "bg-term-page text-term-fg" : ""}`}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={current}
                      aria-controls={`tab-${id}`}
                      title={`Alt+${n + 1}`}
                      className={`max-w-[10rem] truncate ${tabButton} ${current ? "text-term-accent" : ""}`}
                      onClick={() => setActiveTab(id)}
                    >
                      {n + 1}: {dir}
                    </button>
                    {tabs.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Close tab ${n + 1}`}
                        title="Close (Alt+W)"
                        className="cursor-pointer pr-2 hover:text-term-warn"
                        onClick={() => closeTab(id)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                )
              })}
              {tabs.length < MAX_TABS && (
                <button type="button" aria-label="New tab" title="New tab (Alt+T)" className={tabButton} onClick={openTab}>
                  +
                </button>
              )}
              </div>
              <a href="/ctfd" className="ml-auto hidden self-center whitespace-nowrap px-3 underline hover:text-term-accent sm:block">
                classic CTFd view
              </a>
              <div className="ml-auto flex items-center gap-1.5 px-3 sm:ml-0">
                <button
                  type="button"
                  aria-label={minimized ? "Restore" : "Minimize"}
                  title={minimized ? "Restore" : "Minimize"}
                  className={`${windowButton} bg-term-warn`}
                  onClick={() => setMinimized(!minimized)}
                />
                <button
                  type="button"
                  aria-label={maximized ? "Unmaximize" : "Maximize"}
                  title={maximized ? "Unmaximize" : "Maximize"}
                  className={`${windowButton} bg-term-accent`}
                  onClick={() => {
                    setMaximized(!maximized)
                    setMinimized(false)
                  }}
                />
                <button type="button" aria-label="Close" title="Close (exit)" className={`${windowButton} bg-term-close`} onClick={leave} />
              </div>
            </div>
            <div className={minimized ? "hidden" : "relative flex min-h-0 flex-1 flex-col"}>
              <NewsOverlay news={news} />
              {tabs.map((id) => (
                <Pane key={id} id={id} active={id === activeTab} shown={id === activeTab && !minimized} home={id === 1} cwd={cwdOf(id)} setCwd={setCwdOf(id)} shared={shared} />
              ))}
            </div>
            <footer hidden={minimized} className="flex flex-wrap items-stretch border-t border-term-border text-xs text-term-muted">
              <span className="bg-term-accent px-3 py-1.5 font-bold text-term-bg">{ctfName}</span>
              <span className="px-3 py-1.5">
                {account ? `Signed in: ${displayIdentity} · Team: ${teamName}` : "Guest mode"}
                {" · "}
                Score: <span className="text-term-accent">{scoreDisplay}</span>
                {" · "}
                Solved: <span className="text-term-accent">{solvedCountDisplay}</span>
              </span>
              <span className={`hidden lg:block min-w-0 flex-1 truncate px-3 py-1.5 text-right ${account && !account.team ? "text-term-warn" : ""}`}>
                {account
                  ? account.team
                    ? "Submit with: challenge <id> -s editaCTF{flag}"
                    : "Join a team to compete: team create <name>"
                  : "New here? auth register <name> <email>"}
              </span>
              <button
                type="button"
                aria-expanded={news.open}
                onClick={() => news.setOpen(!news.open)}
                className="ml-auto cursor-pointer border-l border-term-border px-3 py-1.5 hover:text-term-accent"
              >
                news{news.unread > 0 && <span className="ml-1 rounded bg-term-warn px-1 font-bold text-term-bg">{news.unread}</span>}
              </button>
              <time className="border-l border-term-border px-3 py-1.5 tabular-nums">
                {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </time>
            </footer>
          </div>
        </div>
      </main>
      {exitPrompt && <ExitDialog onAnswer={exitPrompt.resolve} />}
    </>
  )
}
