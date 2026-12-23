/**
 * A budget caps how many costly actions (database connections, storage writes, mails, calls to other services) one request or
 * job may make. Each use is charged before its action, and a use past the limit is refused before the action starts.
 *
 * Counting is synchronous and in memory, so concurrent work in one request shares one exact count. A budget belongs to one
 * request or job: create it there, never at module scope, where every request would draw on a count that never resets.
 */

/** The facts of a refused use. */
export interface BudgetRefusal {
  resource: string
  /** The most uses the budget allows. */
  limit: number
  /** The uses counted before this one; the refused use adds nothing. */
  used: number
  /** The amount that was refused. */
  requested: number
  /** The budget's own `scope`, when it has one. */
  scope?: string | undefined
}

/** A use that would pass its limit. Its action has not started, and nothing was counted. */
export class BudgetExceededError extends Error {
  get publicError() { return { code: 'BUDGET_EXCEEDED', status: 429 } }
  override readonly name = 'BudgetExceededError'
  readonly code = 'BUDGET_EXCEEDED'
  readonly resource: string
  readonly limit: number
  readonly used: number
  readonly requested: number
  readonly scope: string | undefined
  constructor({ resource, limit, used, requested, scope }: BudgetRefusal) {
    super(`budget exceeded for ${resource}: ${used} of ${limit} used, ${requested} more requested`)
    this.resource = resource
    this.limit = limit
    this.used = used
    this.requested = requested
    this.scope = scope
  }
}

/** Structural guard: true for a BudgetExceededError from any copy of this module (a bundled copy has its own class). */
export function isBudgetExceededError(value: unknown): value is BudgetExceededError {
  if (typeof value !== 'object' || value === null) return false
  const error = value as Record<string, unknown>
  return error.name === 'BudgetExceededError' && error.code === 'BUDGET_EXCEEDED' && typeof error.message === 'string'
    && typeof error.resource === 'string' && typeof error.limit === 'number' && typeof error.used === 'number'
    && typeof error.requested === 'number' && (error.scope === undefined || typeof error.scope === 'string')
}

export interface BudgetOptions<Resource extends string> {
  /** What the budget belongs to, such as a route or a job name. It is carried on the refusal. */
  scope?: string | undefined
  /** The most uses of each resource: a non-negative safe integer, where 0 refuses every use. Copied when the budget is created. */
  limits: Readonly<Record<Resource, number>>
}

/**
 * The meter of one request or job. Every method that takes a resource throws a RangeError when it is not an own key of the
 * limits, so a wrong name never passes as an unlimited one. The members are function properties, not methods, so that
 * TypeScript refuses a budget where one with more resources is required.
 */
export interface Budget<Resource extends string> {
  /**
   * Counts `amount` uses (1 when omitted). Call it before the action. Throws BudgetExceededError, counting nothing, when the
   * whole amount does not fit, and a RangeError for an amount that is not a positive safe integer.
   */
  charge: (resource: Resource, amount?: number) => void
  /** The uses counted so far. */
  used: (resource: Resource) => number
  /** The uses left before the limit. */
  remaining: (resource: Resource) => number
  /** The uses counted so far for every resource, as a frozen plain object that later charges do not change. */
  snapshot: () => Readonly<Record<Resource, number>>
  /**
   * Charges, then calls the action and returns its result. A failed action stays charged, as its cost was incurred. A refusal
   * is thrown at once, also when the action is async: it is not a rejected promise.
   */
  run: <Result>(resource: Resource, action: () => Result, amount?: number) => Result
}

/**
 * Creates the budget of one request or job. The resource names are the keys of `limits`, so a misspelt one does not compile.
 * Throws a RangeError for a limit that is not a non-negative safe integer, and a TypeError when `limits` is not a record or
 * `scope` is not a string.
 */
export function createBudget<Resource extends string>(options: BudgetOptions<Resource>): Budget<Resource> {
  const { scope } = options
  if (scope !== undefined && typeof scope !== 'string') throw new TypeError('budget scope must be a string')
  if (typeof options.limits !== 'object' || options.limits === null || Array.isArray(options.limits)) {
    throw new TypeError('budget limits must be a record of resource names to limits')
  }
  const limits: Readonly<Record<Resource, number>> = Object.freeze({ ...options.limits })
  // A Map holds exactly the declared names and never coerces its key, so an inherited name or a non-string is simply absent.
  const counts = new Map<Resource, number>()
  for (const resource of Object.keys(limits) as Resource[]) {
    if (!Number.isSafeInteger(limits[resource]) || limits[resource] < 0) {
      throw new RangeError(`budget limit for ${resource} must be a non-negative safe integer`)
    }
    counts.set(resource, 0)
  }

  function used(resource: Resource): number {
    const count = counts.get(resource)
    if (count === undefined) throw new RangeError(`budget has no resource ${String(resource)}`)
    return count
  }

  function charge(resource: Resource, amount = 1): void {
    const count = used(resource)
    const limit = limits[resource]
    if (!Number.isSafeInteger(amount) || amount < 1) throw new RangeError('budget amount must be a positive safe integer')
    if (amount > limit - count) throw new BudgetExceededError({ resource, limit, used: count, requested: amount, scope })
    counts.set(resource, count + amount)
  }

  return {
    charge,
    used,
    remaining(resource) {
      const count = used(resource)
      return limits[resource] - count
    },
    // fromEntries defines own properties, so a resource named __proto__ is kept like any other.
    snapshot: () => Object.freeze(Object.fromEntries(counts) as Record<Resource, number>),
    run(resource, action, amount) {
      charge(resource, amount)
      return action()
    },
  }
}
