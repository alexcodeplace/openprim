/** `Ada <ada@example.com>` in two parts, for a provider that takes the name apart from the address. */
export function parseAddress(raw: string): { email: string; name?: string } {
  const [, name = '', email = raw] = raw.match(/^([^<]*)<([^<>]+)>\s*$/) ?? []
  return { ...(name.trim() && { name: name.trim() }), email: email.trim() }
}

export function parseAddresses(value: string | string[], parse = parseAddress): { email: string; name?: string }[] {
  return (Array.isArray(value) ? value : [value]).map((raw) => parse(raw))
}
