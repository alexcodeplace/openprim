/** Counts attempts. Cloudflare's rate limiter has this shape, and so does `dbRateLimit` of `@openprim/db/rate-limit`. */
export type RateLimit = {
  limit(attempt: { key: string }): Promise<{ success: boolean }>
}

/** From `limitVisitors`. Our packages ask it before they do something that anybody can ask for. */
export type VisitorLimit = {
  /** Counts one attempt of this visitor. Throws `RateLimitedError` when there were too many. `what` is counted on its own, such as `contact`. */
  check(request: { headers: Headers }, what: string): Promise<void>
}

export class RateLimitedError extends Error {
  get publicError() { return { code: 'RATE_LIMITED', status: 429 } }
  override readonly name = 'RateLimitedError'
  constructor() {
    super('too many attempts')
  }
}

/**
 * How often one visitor may do something: `limitVisitors(env.VISITORS, (request) => request.headers.get('cf-connecting-ip'))`.
 *
 * Take the address from a header that your host sets, and not from one that anybody can send. Give it a higher number than a limit for one email
 * or account, because a whole office can share an address. Requests without an address that can be read count together, as one visitor. So take
 * one address out of a list: `request.headers.get('x-forwarded-for')?.split(',').at(-1)` is the one that your own proxy wrote.
 */
export function limitVisitors(rateLimit: RateLimit, getIp: (request: { headers: Headers }) => string | null | undefined): VisitorLimit {
  if (typeof rateLimit?.limit !== 'function') throw new TypeError('limitVisitors needs a rate limiter')
  if (typeof getIp !== 'function') throw new TypeError('limitVisitors needs a function that finds the address of the visitor')
  return {
    async check(request, what) {
      const { success } = await rateLimit.limit({ key: `${what}:visitor:${networkOf(getIp(request) ?? '') ?? 'unknown'}` })
      if (!success) throw new RateLimitedError()
    },
  }
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d+)?$/

/**
 * What stands before an IPv4 address in an IPv6 one: on a server that listens to both kinds, and behind the two standard ways to translate.
 * All of IPv4 is in one such network, so its visitors would count as one.
 */
const IPV4_INSIDE = /* @__PURE__ */ new Set(['0:0:0:0:0:ffff', '0:0:0:0:ffff:0', '64:ff9b:0:0:0:0'])

/**
 * What a visitor is counted by: an IPv4 address as it is, and of an IPv6 address the first half. A home or a server gets the whole other half,
 * and can take a new address for every request. Null when this is no address.
 */
export function networkOf(ip: string): string | null {
  const text = ip.trim()
  const parts = IPV4.exec(text)?.slice(1).map(Number)
  if (parts) return parts.every((part) => part <= 255) ? parts.join('.') : null

  // With a port it is in brackets, and an address of the local network can name its interface after a %.
  const address = (/^\[([^\]]*)\](?::\d+)?$/.exec(text)?.[1] ?? text).replace(/%.*$/, '')
  if (!/^[\da-f:.]+$/i.test(address) || !URL.canParse(`http://[${address}]`)) return null
  // Written in the one way that the standard for addresses asks for: small letters, no zeros in front, no IPv4 at the end.
  const [head = '', tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::')
  const groupsOf = (half: string) => half === '' ? [] : half.split(':')
  const [first, last] = [groupsOf(head), groupsOf(tail ?? '')]
  const groups = [...first, ...Array<string>(8 - first.length - last.length).fill('0'), ...last]
  if (IPV4_INSIDE.has(groups.slice(0, 6).join(':'))) {
    return groups.slice(6).flatMap((group) => [Number.parseInt(group, 16) >> 8, Number.parseInt(group, 16) & 255]).join('.')
  }
  return `${groups.slice(0, 4).join(':')}::/64`
}
