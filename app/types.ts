export type FsNode = {
  name: string
  path: string
  type: "dir" | "file"
  children?: FsNode[]
  content?: string
  source?:
    | { kind: "rules" }
    | { kind: "leaderboard" }
    | { kind: "teams" }
    | { kind: "readme"; id: string }
    | { kind: "challenge"; id: string }
    | { kind: "hints"; id: string }
}

export type ChallengeMeta = {
  id: string // slug used in commands and paths
  ctfdId: number
  name: string
  category: string
  points: number
  difficulty: "easy" | "medium" | "hard" | string
  daily?: boolean
  solved?: boolean
}

export type LeaderboardRow = {
  rank: number
  team: string
  score: number
}

export type TeamsRow = {
  name: string
  score: number | null
}

export type TerminalLine = {
  type: "input" | "output" | "system" | "banner"
  text: string
}
