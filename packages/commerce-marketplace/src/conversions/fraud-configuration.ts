import type { AdapterConfig, FraudAction } from '@openprim/affiliate/fraud'
import { invalid } from './errors.js'
import * as validate from './validate.js'

export function copyFraudConfiguration(value: Record<string, AdapterConfig>): Record<string, AdapterConfig> {
  validate.object(value, 'fraudConfig')
  const entries = Object.entries(value)
  if (entries.length > 128) invalid('fraudConfig')
  let nodes = 0
  function json(item: unknown, depth = 0): unknown {
    if (++nodes > 1024 || depth > 4) invalid('fraudConfig.params')
    if (item === null || typeof item === 'boolean') return item
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || Math.abs(item) > Number.MAX_SAFE_INTEGER) invalid('fraudConfig.params')
      return item
    }
    if (typeof item === 'string') return validate.text(item, 'fraudConfig.params', 512)
    if (Array.isArray(item)) {
      if (item.length > 128) invalid('fraudConfig.params')
      return Array.from(item, part => json(part, depth + 1))
    }
    validate.object(item, 'fraudConfig.params')
    if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) invalid('fraudConfig.params')
    const pairs = Object.entries(item)
    if (pairs.length > 128) invalid('fraudConfig.params')
    return Object.fromEntries(pairs.map(([key, part]) => [validate.identifier(key, 'fraudConfig.paramKey', 80), json(part, depth + 1)]))
  }
  return Object.fromEntries(entries.map(([key, entry]) => {
    const name = validate.identifier(key, 'fraudConfig.key', 80)
    validate.object(entry, 'fraudConfig.entry')
    const copied: AdapterConfig = { enabled: validate.flag(entry.enabled, 'fraudConfig.enabled') }
    if (entry.action !== undefined) copied.action = validate.choice<FraudAction>(entry.action, ['pass', 'flag', 'hold', 'block'], 'fraudConfig.action')
    if (entry.params !== undefined) {
      validate.object(entry.params, 'fraudConfig.params')
      copied.params = json(entry.params) as Record<string, unknown>
    }
    return [name, copied]
  }))
}
