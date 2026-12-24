import type { FraudDb } from './types.js'
import type {
  FraudAction,
  FraudAdapter,
  FraudSignal,
  AdapterConfig,
  DecisionPoint,
  PipelineResult,
} from './types.js'
import { insertFraudEvent } from './fraud-events.js'
import type { FraudHostStore } from './host-store.js'
import { FraudContextError } from './errors.js'

const ACTION_SEVERITY: Record<string, number> = {
  pass: 0,
  flag: 1,
  hold: 2,
  block: 3,
}

/** Resolve MAX-severity across all signals. */
export function resolveAction(signals: FraudSignal[]): FraudAction {
  let max = 0
  let result: FraudAction = 'pass'
  for (const s of signals) {
    const sev = ACTION_SEVERITY[s.action] ?? 0
    if (sev > max) {
      max = sev
      result = s.action
    }
  }
  return result
}

/** Downgrade signal action to at most cfg.action if specified. */
export function applyDowngrade(signal: FraudSignal, cfg: AdapterConfig): FraudSignal {
  if (!cfg.action) return signal
  const natural = ACTION_SEVERITY[signal.action] ?? 0
  const cap = ACTION_SEVERITY[cfg.action] ?? 3
  if (natural <= cap) return signal
  return { ...signal, action: cfg.action }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ADAPTERS: FraudAdapter<any>[] = []

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerAdapter(adapter: FraudAdapter<any>): void {
  ADAPTERS.push(adapter)
}

/** Test-only: clear the in-memory adapter registry between cases. */
export function resetAdaptersForTest(): void {
  ADAPTERS.length = 0
}

export function getAdaptersForPoint(point: DecisionPoint): FraudAdapter<unknown>[] {
  return ADAPTERS.filter((a) => a.points.includes(point))
}

/** A check that is on and can't ask your app would find nothing, or hold everything. So say what is missing before anything is checked. */
function assertHostAnswers(adapters: FraudAdapter<unknown>[], ctx: unknown): void {
  const host = (ctx as { host?: FraudHostStore } | null)?.host
  for (const { key, needs = [] } of adapters) {
    const missing = needs.find((name) => typeof host?.[name] !== 'function')
    if (missing) {
      throw new FraudContextError(`host.${missing}`, `The fraud check ${key} is on and needs ${missing} from your app. Add it, or switch the check off with { '${key}': { enabled: false } }.`)
    }
  }
}

export interface RunPipelineInput<Ctx> {
  point: DecisionPoint
  ctx: Ctx
  userId: string
  referralId?: string
  fraudConfig: Record<string, AdapterConfig>
  db: FraudDb
  /** If false, skip fraud_events insert (e.g. CLICK → AE-only). */
  persistEvents?: boolean
  /** Require an actual successful evaluation before an economically significant decision. */
  requireEvaluation?: boolean
}

export async function runFraudPipeline<Ctx>(input: RunPipelineInput<Ctx>): Promise<PipelineResult> {
  const requirement = input.requireEvaluation
  if (requirement !== undefined && typeof requirement !== 'boolean') throw new FraudContextError('requireEvaluation')
  if (!input.fraudConfig || typeof input.fraudConfig !== 'object') throw new FraudContextError('fraudConfig')
  const failClosed = input.point === 'EARN' || requirement === true
  const adapters = getAdaptersForPoint(input.point)
  const enabledAdapters = adapters.filter(
    (a) => (input.fraudConfig[a.key] ?? { enabled: true }).enabled !== false,
  )

  // EARN and explicitly required evaluations cannot silently pass with no active checks.
  if (failClosed && enabledAdapters.length === 0) {
    return { action: 'hold', signals: [] }
  }

  assertHostAnswers(enabledAdapters, input.ctx)

  const signals: FraudSignal[] = []

  for (const adapter of enabledAdapters) {
      const cfg: AdapterConfig = input.fraudConfig[adapter.key] ?? { enabled: true }
      try {
        const raw = await adapter.evaluate(input.ctx, cfg)
        if (!raw || raw.action === 'pass') continue
        const signal = applyDowngrade(raw, cfg)
        signals.push(signal)
        if (input.persistEvents !== false) {
          await insertFraudEvent(input.db, {
            userId: input.userId,
            referralId: input.referralId,
            decisionPoint: input.point,
            signal,
          })
        }
      } catch {
        const diagnosticAdapter = /^[a-z0-9_-]{1,80}$/.test(adapter.key) ? adapter.key : 'invalid-adapter'
        console.error(`[fraud-pipeline] adapter=${diagnosticAdapter} code=adapter_error`)
        // Preserve ordinary signup availability; required decisions retain a failure hold.
        if (!failClosed) continue
        const signal: FraudSignal = {
          adapter: adapter.key,
          action: 'hold',
          codes: ['adapter_error'],
        }
        signals.push(signal)
        if (input.persistEvents !== false) {
          await insertFraudEvent(input.db, {
            userId: input.userId,
            referralId: input.referralId,
            decisionPoint: input.point,
            signal,
          })
        }
      }
  }

  return { action: resolveAction(signals), signals }
}
