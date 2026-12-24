import type { PaletteSet, ActiveSelection, EffectiveTokens, Result } from './types'
import { ThemeResolutionError, ThemeOverrideError, isThemeError, type ThemeError } from './errors'

export function resolveMode(pref: 'light' | 'dark' | 'system', systemPrefersDark: boolean): 'light' | 'dark' {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light'
  return pref
}

/** Returns a NEW EffectiveTokens; throws ThemeOverrideError (typed) on an unknown override key. */
export function mergeOverrides(base: EffectiveTokens, overrides?: Partial<EffectiveTokens>): EffectiveTokens {
  if (!overrides) return { ...base }
  for (const key of Object.keys(overrides)) {
    if (!(key in base)) throw new ThemeOverrideError(key)
  }
  return { ...base, ...overrides }
}

export function resolveActiveTheme(args: {
  themes: PaletteSet[]
  selection: ActiveSelection
  systemPrefersDark: boolean
}): Result<EffectiveTokens, ThemeError> {
  const { themes, selection, systemPrefersDark } = args
  const theme = themes.find((t) => t.id === selection.themeId)
  if (!theme) return { ok: false, error: new ThemeResolutionError(`unknown theme: ${selection.themeId}`) }
  const palette = theme.palettes.find((p) => p.id === selection.paletteId)
  if (!palette) return { ok: false, error: new ThemeResolutionError(`unknown palette: ${selection.paletteId}`) }
  const mode = resolveMode(selection.mode, systemPrefersDark)
  const base = { ...palette.colors[mode], ...theme.shape[mode] } as EffectiveTokens
  try {
    return { ok: true, value: mergeOverrides(base, selection.overrides) }
  } catch (e) {
    if (e instanceof ThemeOverrideError) return { ok: false, error: e }
    if (isThemeError(e)) return { ok: false, error: e as ThemeError }
    throw e
  }
}
