export const TOKEN = /\{\{(\w+)\}\}/g

export function value(data: Record<string, string>, key: string): string {
  return Object.hasOwn(data, key) ? String(data[key] ?? '') : ''
}
