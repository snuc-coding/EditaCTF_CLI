// Browser stand-in for the one thing cmd-ts imports from "node:util".
export function inspect(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value)
}
