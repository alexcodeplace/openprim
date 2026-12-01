import { TOKEN, value } from './slots.js'

/** Substitutes values in plain text. Missing keys become empty strings. */
export function render(tpl: string, data: Record<string, string>): string {
  return tpl.replace(TOKEN, (_match, key: string) => value(data, key))
}
