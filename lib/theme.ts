// Terminal colour themes. Each one is a base16 palette; app/styles.css decides
// which palette entry colours what.
import themes from "virtual:themes"

export type Theme = {
  id: string // file name in themes/, used in the `theme` command
  name: string
  variant: "dark" | "light"
  palette: Record<string, string>
}

export const DEFAULT_THEME = "editactf"
// The default first, the rest by id
export const THEMES: Theme[] = [...themes].sort((a, b) => Number(b.id === DEFAULT_THEME) - Number(a.id === DEFAULT_THEME))

export const findTheme = (id: string) => THEMES.find((t) => t.id === id)

export function applyTheme(theme: Theme) {
  const root = document.documentElement
  for (const [slot, colour] of Object.entries(theme.palette)) root.style.setProperty(`--${slot}`, colour)
  root.style.colorScheme = theme.variant
}
