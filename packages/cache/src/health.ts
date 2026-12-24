import type { HealthCheck } from '@openprim/util/health'
import type { CacheStore } from './index.js'

/** Cloudflare KV refuses less. */
const TTL_SECONDS = 60

/** Writes a value, reads it back and deletes it. For `handleHealth` of `@openprim/util/health`. */
export function cacheHealth(cache: Pick<CacheStore, 'get' | 'set' | 'del'>, name = 'cache'): HealthCheck {
  return {
    name,
    async check() {
      // A key of its own, because two monitors can ask at the same moment.
      const key = `__health_probe__:${crypto.randomUUID()}`
      await cache.set(key, key, { ttl: TTL_SECONDS })
      const found = await cache.get<string>(key)
      // When this fails, the key goes by itself.
      await cache.del(key).catch(() => undefined)
      // Your site still works without a cache, only slower.
      return found === key ? undefined : { status: 'degraded', detail: 'a value that was just written is not there' }
    },
  }
}
