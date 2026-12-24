/**
 * Which addresses are on the public internet. This reads the text of an address. Where a name leads shows only when something connects:
 * that is what `publicFetch` of `@openprim/util/public-address/node` looks at.
 */

/** Every range that IANA lists as not globally reachable, the relays of 6to4, multicast, the reserved block, and the address of the Azure platform. */
const LOCAL_V4: readonly (readonly [start: string, bits: number])[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['168.63.129.16', 32], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]

/** Names that belong to one network or to nobody. */
const LOCAL_ENDINGS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  'local', 'localhost', 'localdomain', 'internal', 'intranet', 'private', 'lan', 'home', 'corp', 'svc', 'consul', 'invalid', 'test', 'onion', 'arpa',
])

/** An IPv4 address as a number. Null with a zero in front of a part, because some systems read `012` as 10. */
function readV4(address: string): number | null {
  const parts = address.split('.')
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return null
  return parts.reduce((value, part) => value * 256 + Number(part), 0)
}

const isPublicV4 = (value: number) => !LOCAL_V4.some(([start, bits]) => {
  const size = 2 ** (32 - bits)
  return Math.floor(value / size) === readV4(start)! / size
})

function isPublicV6(address: string): boolean {
  if (!/^[\da-f:.]{2,45}$/i.test(address) || !URL.canParse(`http://[${address}]`)) return false
  // The parser writes every address in one way. A group is empty where zeros are left out.
  const [first = 0, second = 0] = new URL(`http://[${address}]`).hostname.slice(1).split(':').map((group) => Number.parseInt(group || '0', 16))
  // Only 2000::/3 is given out.
  if (first >> 13 !== 1) return false
  // 2001::/23 has Teredo, ORCHID and benchmarking, and 2002::/16 is 6to4. Such a tunnel can lead to a private IPv4 address.
  return !(first === 0x2001 && (second < 0x200 || second === 0xdb8)) && first !== 0x2002 && !(first === 0x3fff && second < 0x1000)
}

/** Whether an IPv4 or IPv6 address, without brackets, is on the public internet. False for everything that is no address. */
export function isPublicIp(address: string): boolean {
  if (typeof address !== 'string') return false
  const v4 = readV4(address)
  return v4 === null ? isPublicV6(address) : isPublicV4(v4)
}

function isPublicName(name: string): boolean {
  const labels = name.toLowerCase().split('.')
  const last = labels.at(-1)!
  return labels.length > 1 && name.length <= 253 && labels.every((label) => /^[a-z\d_-]{1,63}$/.test(label)) && !/^\d/.test(last) && !LOCAL_ENDINGS.has(last)
}

const withoutLastDot = (hostname: string) => hostname.replace(/\.$/, '')

/** Whether the `hostname` of a `URL` is a public IP address, or a full name outside the endings of private networks. */
export function isPublicHost(hostname: string): boolean {
  if (typeof hostname !== 'string') return false
  const host = withoutLastDot(hostname)
  if (host.startsWith('[') && host.endsWith(']')) return isPublicV6(host.slice(1, -1))
  return isPublicIp(host) || isPublicName(host)
}

export interface PublicUrlOptions {
  /** `['https:']` unless you say otherwise. */
  protocols?: readonly string[]
  /** `'any'` allows an address with a port. */
  ports?: 'any'
}

/**
 * The address of a server on the public internet that somebody typed, or null. It needs a full name: an IP address in any notation is
 * refused, and so are a user name, a password and a port.
 */
export function publicUrl(value: unknown, { protocols = ['https:'], ports }: PublicUrlOptions = {}): URL | null {
  let url: URL
  try {
    url = new URL(String(value))
  } catch {
    return null
  }
  if (!protocols.includes(url.protocol) || url.username || url.password || (url.port && ports !== 'any')) return null
  return isPublicName(withoutLastDot(url.hostname)) ? url : null
}

/** Nothing was sent, because the host is not on the public internet. It never says which address a name leads to. */
export class NotPublicError extends Error {
  override readonly name = 'NotPublicError'
  constructor(readonly host: string) { super(`${host} is not on the public internet`) }
}

/** Works across copies of this package. `outboundFetch` has the error as the `cause` of its own. */
export function isNotPublicError(error: unknown): error is NotPublicError {
  const { name, host } = (error ?? {}) as { name?: unknown; host?: unknown }
  return name === 'NotPublicError' && typeof host === 'string'
}
