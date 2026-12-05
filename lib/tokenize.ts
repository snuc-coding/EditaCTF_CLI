// Command line splitting with quoted arguments.
//   auth register "Ada Lovelace" ada@example.com
// A single or double quote only opens at the start of an argument or right after
// '=', so apostrophes in names and quotes inside a flag stay literal. Inside
// quotes, a backslash escapes the surrounding quote character or a backslash.
export type Token = { value: string; start: number }

export function tokenize(line: string): { tokens: Token[]; unterminated: boolean } {
  const tokens: Token[] = []
  let current: Token | null = null
  let quote = "" // the quote character we are inside, if any
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === "\\" && (line[i + 1] === quote || line[i + 1] === "\\")) current!.value += line[++i]
      else if (ch === quote) quote = ""
      else current!.value += ch
    } else if (/\s/.test(ch)) {
      if (current) tokens.push(current)
      current = null
    } else {
      const opens = (ch === '"' || ch === "'") && (!current || current.value.endsWith("="))
      current ??= { value: "", start: i }
      if (opens) quote = ch
      else current.value += ch
    }
  }
  if (current) tokens.push(current)
  return { tokens, unterminated: quote !== "" }
}

// Writes a value back so that tokenize() reads it as one argument.
export function quoteArg(value: string, close = true): string {
  if (!/\s|^["']/.test(value)) return value
  return `"${value.replace(/[\\"]/g, "\\$&")}${close ? '"' : ""}`
}

// Passwords are prompted for, but one may still be typed on the command line out
// of habit. This is the index where it would be.
function passwordIndex(words: string[]): number | null {
  const [cmd, sub] = words
  if (cmd === "auth" && sub === "register") return 4
  if (cmd === "auth" && sub === "login") return 3
  if (cmd === "team" && (sub === "create" || sub === "join")) return 3
  return null
}

// Hides the password and anything typed after it.
export function maskSecret(line: string): string {
  const { tokens } = tokenize(line)
  const index = passwordIndex(tokens.map((t) => t.value))
  if (index === null || !tokens[index]) return line
  return line.slice(0, tokens[index].start) + "********"
}

export function isSecretCommand(line: string): boolean {
  return maskSecret(line) !== line
}
