// Bundles themes/*.yaml (base16 schemes) as the module "virtual:themes".
import { readdir, readFile } from "node:fs/promises"
import { join, resolve } from "node:path"

const SLOTS = [..."0123456789ABCDEF"].map((d) => `base0${d}`)

// Schemes are flat `key: "value"` lines, so no YAML library is needed.
export function parseScheme(text, file) {
  const field = (key) => {
    const value = new RegExp(`^\\s*${key}:\\s*(?:"([^"]*)"|'([^']*)'|([^#\\n]*))`, "m").exec(text)
    const found = (value?.[1] ?? value?.[2] ?? value?.[3])?.trim()
    if (!found) throw new Error(`${file}: missing '${key}'`)
    return found
  }
  const colour = (slot) => {
    const raw = new RegExp(`^\\s*${slot}:\\s*["']?#?([0-9a-fA-F]{6})\\b`, "m").exec(text)
    if (!raw) throw new Error(`${file}: '${slot}' is missing or not a six-digit hex colour`)
    return `#${raw[1].toLowerCase()}`
  }
  const variant = field("variant")
  if (variant !== "dark" && variant !== "light") throw new Error(`${file}: variant must be dark or light`)
  return { name: field("name"), variant, palette: Object.fromEntries(SLOTS.map((s) => [s, colour(s)])) }
}

export const themesPlugin = {
  name: "themes",
  setup(build) {
    const dir = resolve("themes")
    build.onResolve({ filter: /^virtual:themes$/ }, ({ path }) => ({ path, namespace: "themes" }))
    build.onLoad({ filter: /.*/, namespace: "themes" }, async () => {
      const files = (await readdir(dir)).filter((f) => f.endsWith(".yaml")).sort()
      const themes = await Promise.all(
        files.map(async (f) => ({ id: f.slice(0, -".yaml".length), ...parseScheme(await readFile(join(dir, f), "utf8"), f) })),
      )
      return { contents: JSON.stringify(themes), loader: "json", watchDirs: [dir], watchFiles: files.map((f) => join(dir, f)) }
    })
  },
}
