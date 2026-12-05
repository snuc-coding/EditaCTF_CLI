// The terminal's virtual file tree, built in the browser from the challenge list.
import type { ChallengeMeta, FsNode } from "@/app/types"

function dir(name: string, path: string, children: FsNode[] = []): FsNode {
  return { name, path, type: "dir", children }
}

function file(parent: string, name: string, source: FsNode["source"]): FsNode {
  return { name, path: `${parent === "/" ? "" : parent}/${name}`, type: "file", source }
}

export function buildFs(challenges: ChallengeMeta[]): FsNode {
  const categories = new Map<string, FsNode>()
  const daily = dir("daily", "/daily")
  for (const c of challenges) {
    let category = categories.get(c.category)
    if (!category) {
      category = dir(c.category, `/challenges/${c.category}`)
      categories.set(c.category, category)
    }
    const path = `${category.path}/${c.id}`
    category.children!.push(
      dir(c.id, path, [
        file(path, "README.md", { kind: "readme", id: c.id }),
        file(path, "challenge.txt", { kind: "challenge", id: c.id }),
        file(path, "hints.txt", { kind: "hints", id: c.id }),
      ]),
    )
    if (c.daily) daily.children!.push(file("/daily", `${c.id}.txt`, { kind: "challenge", id: c.id }))
  }
  return dir("/", "/", [
    file("/", "rules.txt", { kind: "rules" }),
    file("/", "leaderboard.json", { kind: "leaderboard" }),
    file("/", "teams.json", { kind: "teams" }),
    dir("challenges", "/challenges", [...categories.values()]),
    daily,
  ])
}
