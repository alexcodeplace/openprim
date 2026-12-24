/**
 * `@openprim/util/health` — asks whether the things that your site needs are working, and answers with a page for a monitor.
 */

export type HealthStatus = 'ok' | 'degraded' | 'down'

export interface HealthCheck {
  name: string
  /** Comes to its end when everything works, and throws when not. Return a status and a `detail` if you have more to say. */
  check(): Promise<void | { status: HealthStatus; detail?: string }>
}

export interface HealthResult {
  name: string
  status: HealthStatus
  /** Your own words, or that the check failed or took too long. Never the error, because it can hold a password or an address. */
  detail?: string
  latencyMs: number
}

export interface Health {
  /** The worst one of all checks. */
  status: HealthStatus
  checks: HealthResult[]
}

export interface HealthOptions {
  /** A check that takes longer is down. 5000 when you don't say. */
  timeoutMs?: number
}

/** Runs all checks at the same time. It never throws, so a page can show the result also when nothing works. */
export async function aggregateHealth(checks: readonly HealthCheck[], { timeoutMs = 5000 }: HealthOptions = {}): Promise<Health> {
  const results = await Promise.all(checks.map((check) => run(check, timeoutMs)))
  const has = (status: HealthStatus) => results.some((result) => result.status === status)
  return { status: has('down') ? 'down' : has('degraded') ? 'degraded' : 'ok', checks: results }
}

/** The answer for a monitor: 200, or 503 when something is down, as JSON that nobody keeps. */
export async function handleHealth(checks: readonly HealthCheck[], options?: HealthOptions): Promise<Response> {
  const health = await aggregateHealth(checks, options)
  return Response.json(health, { status: health.status === 'down' ? 503 : 200, headers: { 'cache-control': 'no-store' } })
}

async function run(item: HealthCheck, timeoutMs: number): Promise<HealthResult> {
  const { name } = item
  const start = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ status: HealthStatus; detail: string }>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'down', detail: 'no answer in time' }), timeoutMs)
  })
  try {
    // `async`, because a check can also throw before it gives a promise.
    const { status, detail } = await Promise.race([(async () => item.check())(), late]) ?? { status: 'ok' as const, detail: undefined }
    return { name, status, ...(detail !== undefined && { detail }), latencyMs: Date.now() - start }
  } catch {
    return { name, status: 'down', detail: 'check failed', latencyMs: Date.now() - start }
  } finally {
    clearTimeout(timer)
  }
}
