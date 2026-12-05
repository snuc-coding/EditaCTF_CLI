// Builds the static site into out/.   --serve rebuilds on request for local work.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { basename, resolve } from "node:path"
import tailwind from "@tailwindcss/postcss"
import * as esbuild from "esbuild"
import postcss from "postcss"
import { themesPlugin } from "./themes.mjs"

const serve = process.argv.includes("--serve")

// Runs Tailwind over imported stylesheets; it picks up class names from the sources.
const tailwindPlugin = {
  name: "tailwind",
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      const { css } = await postcss([tailwind()]).process(await readFile(path, "utf8"), { from: path })
      return { contents: css, loader: "css", watchDirs: ["app", "lib"] }
    })
  },
}
// cmd-ts is written for Node.
const nodeShims = {
  name: "node-shims",
  setup(build) {
    build.onResolve({ filter: /^node:util$/ }, () => ({ path: resolve("lib/node-util.ts") }))
  },
}

const options = {
  entryPoints: ["app/main.tsx"],
  bundle: true,
  outdir: "out/assets",
  entryNames: serve ? "[name]" : "[name]-[hash]",
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  minify: !serve,
  metafile: true,
  plugins: [tailwindPlugin, nodeShims, themesPlugin],
  // cmd-ts and its colour library expect a Node-like `process`.
  banner: { js: "var process={env:{},argv:[],platform:'browser'};" },
  define: { "process.env.NODE_ENV": JSON.stringify(serve ? "development" : "production") },
  logLevel: "info",
}

async function writeHtml(js, css) {
  const html = await readFile("app/index.html", "utf8")
  await writeFile("out/index.html", html.replace("{{js}}", js).replace("{{css}}", css))
}

await rm("out", { recursive: true, force: true })
await mkdir("out", { recursive: true })
await cp("public", "out", { recursive: true })

if (serve) {
  await writeHtml("main.js", "main.css")
  const context = await esbuild.context(options)
  await context.watch()
  const { port } = await context.serve({ servedir: "out", host: "127.0.0.1" })
  console.log(`serving http://127.0.0.1:${port}/ (CTFd calls need the same-origin proxy)`)
} else {
  const { metafile } = await esbuild.build(options)
  const [js, { cssBundle }] = Object.entries(metafile.outputs).find(([, o]) => o.entryPoint)
  await writeHtml(basename(js), basename(cssBundle))
}
