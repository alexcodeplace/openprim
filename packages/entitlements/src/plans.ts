import type { PostgresTransaction, Querier, Schema } from '@openprim/db'
import { lock } from '@openprim/db/locking'
import { eq, sql } from 'drizzle-orm'
import { EntitlementExpiryError, EntitlementTierError, PlanLimitError, PlanRequiredError } from './errors.js'
import { monthOf } from './month.js'
import type { MonthlyLimit } from './monthly.js'
import { ownerExtras, ownerPlans } from './plans-schema.js'

export { isPlanLimitError, isPlanRequiredError, PlanLimitError, PlanRequiredError } from './errors.js'
export { ownerExtras, ownerPlans, plansSchema, pushSchema, type PlansSchema } from './plans-schema.js'

/** What one plan has. Every plan names the same features and limits, so a slip of the finger doesn't compile. */
export type PlanContents<Feature extends string, Monthly extends string, Limit extends string> = {
  /** What is on and what is off. */
  features?: { readonly [Name in Feature]: boolean }
  /** How much of something in a calendar month. `Infinity` has no limit. */
  monthly?: { readonly [Name in Monthly]: number }
  /** How many of something at the same time, such as seats. `Infinity` has no limit. */
  limits?: { readonly [Name in Limit]: number }
}

/** What an owner has on top of the plan. A number is so many more, and null takes an extra away. */
export type PlanExtras<Feature extends string, Monthly extends string, Limit extends string> = {
  features?: { readonly [Name in Feature]?: true | null }
  monthly?: { readonly [Name in Monthly]?: number | null }
  limits?: { readonly [Name in Limit]?: number | null }
}

/** One of your plans, or any text, such as one from the database, which is checked when it runs. A wrong name in the code doesn't compile. */
export type PlanName<Plan extends string, Given extends string> = string extends Given ? Given : Plan

export type PlanPeriod = {
  /** From then on the owner has the default plan, also when nobody calls. Without it the plan has no end. */
  until?: Date | null
}

/** What a plan allows for a calendar month. It has the shape of `EntitlementPolicy` in `@openprim/metering`. */
export type PlanMonthlyLimit = Omit<MonthlyLimit, 'overage'> & { overage: 'deny' | 'allow' }

export type PlanMonthlyLimits<Monthly extends string> = {
  /** From here `createMetering` knows the names, so that a wrong one doesn't compile. */
  readonly '~meters': readonly Monthly[]
  resolve(subject: { account: string }, meter: Monthly, at: Date): Promise<PlanMonthlyLimit | null>
}

/** The part of `createMetering` that says what was used. */
export type PlanUsage<Monthly extends string> = {
  usage(query: { subject: { tenantId: string; account: string }; meter: Monthly; at: Date }): Promise<{ committed: bigint; reserved: bigint }>
}

/** `limit` and `left` are null when there is no limit. */
export type PlanCount = { limit: number | null; used: number; left: number | null }

export type PlanOverview<Plan extends string, Feature extends string, Monthly extends string, Limit extends string> = {
  plan: Plan
  /** When the plan ends by itself, or null. */
  until: Date | null
  features: Record<Feature, boolean>
  monthly: Record<Monthly, PlanCount>
  limits: Record<Limit, PlanCount>
  /** When the numbers in `monthly` start again. */
  monthlyStartsAgain: Date
}

/** What the page needs from your app: the `metering` for the monthly limits, and how many of the other things there are now. */
export type PlanCounts<Monthly extends string, Limit extends string> =
  & ([Monthly] extends [never] ? { metering?: undefined } : { metering: PlanUsage<Monthly> })
  & ([Limit] extends [never] ? { used?: undefined } : { used: Readonly<Record<Limit, number>> })

export interface Plans<Plan extends string, Feature extends string = never, Monthly extends string = never, Limit extends string = never> {
  /** The plan of an owner without any. */
  readonly defaultPlan: Plan

  /**
   * Gives the owner this plan, and with null the default one. It takes your transaction, and calling it again changes nothing. What was used
   * this month stays counted, and extras stay, too. It doesn't ask who calls.
   */
  setPlan<S extends Schema, Given extends string>(db: Querier<S>, owner: string, plan: PlanName<Plan, Given> | null, period?: PlanPeriod): Promise<void>

  /**
   * Gives one owner something on top of every plan: `{ limits: { seats: 5 } }` is five more seats. Calling it again doesn't add another five: each
   * extra that you name is replaced, together with its `until`, and the others stay. It doesn't ask who calls.
   */
  setExtras<S extends Schema>(db: Querier<S>, owner: string, extras: PlanExtras<Feature, Monthly, Limit>, period?: PlanPeriod): Promise<void>

  planOf<S extends Schema>(db: Querier<S>, owner: string): Promise<{ plan: Plan; until: Date | null }>
  can<S extends Schema>(db: Querier<S>, owner: string, feature: Feature): Promise<boolean>
  /** Throws `PlanRequiredError` when the owner doesn't have the feature. */
  assertCan<S extends Schema>(db: Querier<S>, owner: string, feature: Feature): Promise<void>
  /** How many the owner may have. `Infinity` without a limit. To add one, use `assertRoom`, because two can ask at once. */
  limit<S extends Schema>(db: Querier<S>, owner: string, limit: Limit): Promise<number>

  /**
   * Throws `PlanLimitError` when there is no room for one more. Call it in the transaction that adds it. Others who want to add one wait here
   * until your transaction has ended. `count` says how many there are now, and runs after the wait. Your transaction needs
   * the isolation level read committed, which is the usual one. It throws a `TypeError` at the higher ones, where `count` can see what was there
   * before the wait.
   */
  assertRoom<S extends Schema>(tx: PostgresTransaction<S>, owner: string, limit: Limit, count: () => PromiseLike<number>, adding?: number): Promise<void>

  /** The `policies` for `createMetering`. The meters are the names in `monthly`, and the account is the owner. */
  monthlyLimits<S extends Schema>(db: Querier<S>): PlanMonthlyLimits<Monthly>

  /** Everything for the page about the plan, ready to be sent as JSON. */
  overview<S extends Schema>(db: Querier<S>, owner: string, counts: PlanCounts<Monthly, Limit>): Promise<PlanOverview<Plan, Feature, Monthly, Limit>>
}

type Kind = 'features' | 'monthly' | 'limits'
const KINDS = ['features', 'monthly', 'limits'] as const
type Names = Readonly<Record<Kind, ReadonlySet<string>>>
type GivenExtras = Readonly<Partial<Record<Kind, Readonly<Record<string, true | number | null | undefined>>>>>
type Contents = Readonly<Partial<Record<Kind, Readonly<Record<string, boolean | number>>>>>

/** Says boolean, because a number that is no amount is still a number, such as `Infinity`. */
const isAmount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0

function assertKinds(given: object, from: string): void {
  const wrong = Object.keys(given).find((kind) => !(KINDS as readonly string[]).includes(kind))
  if (wrong !== undefined) throw new TypeError(`${from}: there is no ${wrong}, only ${KINDS.join(', ')}`)
}

/** Every plan names the same things, also in plain JavaScript. */
function checkPlans(plans: Readonly<Record<string, Contents>>): Names {
  const names = (kind: Kind) => new Set(Object.values(plans).flatMap((plan) => Object.keys(plan[kind] ?? {})))
  const all = { features: names('features'), monthly: names('monthly'), limits: names('limits') }
  for (const [plan, contents] of Object.entries(plans)) {
    assertKinds(contents, `definePlans: ${plan}`)
    for (const kind of KINDS) {
      const given = contents[kind]
      if (!given) continue // the whole part is off, or 0
      for (const name of all[kind]) {
        const value = Object.hasOwn(given, name) ? given[name] : undefined
        if (kind === 'features' ? typeof value === 'boolean' : isAmount(value) || value === Infinity) continue
        throw new TypeError(`definePlans: ${plan}.${kind}.${name} must be ${kind === 'features' ? 'true or false' : 'a whole number, 0 or more, or Infinity'}`)
      }
    }
  }
  return all
}

function assertOwner(owner: unknown): void {
  // An empty owner is a variable that is missing, and everybody without one would share a plan.
  if (typeof owner !== 'string' || !owner.trim()) throw new TypeError('the owner of a plan must not be empty')
}

function endOf({ until = null }: PlanPeriod): Date | null {
  if (until !== null && !(until instanceof Date && Number.isFinite(until.getTime()))) throw new EntitlementExpiryError()
  return until
}

/**
 * Says what each plan has, in one place. `default` is the plan of everybody without one, and of everybody whose plan has ended.
 */
export function definePlans<
  Plan extends string,
  Feature extends string = never,
  Monthly extends string = never,
  Limit extends string = never,
>(
  given: { readonly [Name in Plan]: PlanContents<Feature, Monthly, Limit> },
  options: { default: NoInfer<Plan> },
): Plans<Plan, Feature, Monthly, Limit> {
  const plans = structuredClone<unknown>(given) as Readonly<Record<string, Contents>>
  const defaultPlan: Plan = options.default
  const names = checkPlans(plans)

  function assertPlan(plan: string): asserts plan is Plan {
    if (!Object.hasOwn(plans, plan)) throw new EntitlementTierError(plan)
  }
  assertPlan(defaultPlan)

  function assertName(kind: Kind, name: string): void {
    if (!names[kind].has(name)) throw new TypeError(`no plan has ${name} in ${kind}`)
  }

  /** The plan and the extras that hold at this moment, in one query. */
  async function read<S extends Schema>(db: Querier<S>, owner: string, at: Date) {
    assertOwner(owner)
    const rows = await db.execute<{ kind: string; name: string; amount: unknown; ends: unknown }>(sql`
      SELECT 'plan' AS kind, plan AS name, NULL::bigint AS amount, (extract(epoch FROM until) * 1000)::bigint AS ends
      FROM entitlement_plans WHERE owner = ${owner} AND (until IS NULL OR until > ${at.toISOString()}::timestamptz)
      UNION ALL
      SELECT kind, name, amount, NULL::bigint
      FROM entitlement_extras WHERE owner = ${owner} AND (until IS NULL OR until > ${at.toISOString()}::timestamptz)`)
    const row = rows.find(({ kind }) => kind === 'plan')
    const plan: string = row?.name ?? defaultPlan
    // Never the default plan in silence, because somebody pays for the other one.
    assertPlan(plan)
    const extra = new Map(rows.map(({ kind, name, amount }) => [`${kind}:${name}`, Number(amount ?? 0)]))
    const contents = plans[plan]
    return {
      plan,
      until: row?.ends == null ? null : new Date(Number(row.ends)),
      has: (feature: string) => contents?.features?.[feature] === true || extra.has(`features:${feature}`),
      amount: (kind: 'monthly' | 'limits', name: string) => Number(contents?.[kind]?.[name] ?? 0) + (extra.get(`${kind}:${name}`) ?? 0),
    }
  }

  async function can<S extends Schema>(db: Querier<S>, owner: string, feature: Feature): Promise<boolean> {
    assertName('features', feature)
    return (await read(db, owner, new Date())).has(feature)
  }

  async function limit<S extends Schema>(db: Querier<S>, owner: string, name: Limit): Promise<number> {
    assertName('limits', name)
    return (await read(db, owner, new Date())).amount('limits', name)
  }

  return {
    defaultPlan,

    async setPlan(db, owner, plan, period = {}) {
      assertOwner(owner)
      const until = endOf(period)
      if (plan === null) {
        await db.delete(ownerPlans).where(eq(ownerPlans.owner, owner))
        return
      }
      assertPlan(plan)
      await db.insert(ownerPlans).values({ owner, plan, until }).onConflictDoUpdate({ target: ownerPlans.owner, set: { plan, until } })
    },

    async setExtras(db, owner, extras, period = {}) {
      assertOwner(owner)
      assertKinds(extras, 'setExtras')
      const until = endOf(period)
      const rows = KINDS.flatMap((kind) => Object.entries((extras as unknown as GivenExtras)[kind] ?? {}).flatMap(([name, value]) => {
        if (value === undefined) return []
        assertName(kind, name)
        if (value !== null && !(kind === 'features' ? value === true : isAmount(value))) {
          throw new TypeError(`setExtras: ${kind}.${name} must be ${kind === 'features' ? 'true' : 'a whole number, 0 or more,'} or null`)
        }
        // Taken away means that it has ended, so that one statement does it all.
        return [{ owner, kind, name, amount: typeof value === 'number' ? value : null, until: value === null ? new Date(0) : until }]
      }))
      if (rows.length === 0) return
      await db.insert(ownerExtras).values(rows).onConflictDoUpdate({
        target: [ownerExtras.owner, ownerExtras.kind, ownerExtras.name],
        set: { amount: sql`excluded.amount`, until: sql`excluded.until` },
      })
    },

    async planOf(db, owner) {
      const { plan, until } = await read(db, owner, new Date())
      return { plan, until }
    },

    can,

    async assertCan(db, owner, feature) {
      if (!(await can(db, owner, feature))) throw new PlanRequiredError(feature)
    },

    limit,

    async assertRoom(tx, owner, name, count, adding = 1) {
      assertOwner(owner)
      assertName('limits', name)
      if (!isAmount(adding)) throw new TypeError('assertRoom: adding must be a whole number, 0 or more')
      const [level] = await tx.execute<{ isolation: string }>(sql`SELECT current_setting('transaction_isolation') AS isolation`)
      // Such a transaction doesn't see what the one it waited for has added.
      if (level?.isolation === 'repeatable read' || level?.isolation === 'serializable') throw new TypeError('assertRoom needs a transaction with the isolation level read committed, which is the usual one')
      await lock(tx, `openprim.entitlements:${name}:${owner}`)
      const [max, now] = [await limit(tx, owner, name), await count()]
      // A text or a missing number would let everybody in.
      if (!isAmount(now)) throw new TypeError('assertRoom: count must give a whole number')
      if (now + adding > max) throw new PlanLimitError(name, max)
    },

    monthlyLimits: (db) => ({
      '~meters': [...names.monthly] as Monthly[],
      async resolve({ account }, meter, at) {
        if (!names.monthly.has(meter)) return null
        const { plan, amount } = await read(db, account, at)
        const included = amount('monthly', meter)
        return {
          meter,
          includedUnits: included === Infinity ? 0n : BigInt(included),
          overage: included === Infinity ? 'allow' : 'deny',
          period: monthOf(at),
          version: `${plan}: ${included} a month`,
        }
      },
    }),

    async overview(db, owner, counts) {
      const { metering, used } = counts as unknown as { metering: PlanUsage<string>; used: Readonly<Record<string, number>> }
      const at = new Date()
      const { plan, until, has, amount } = await read(db, owner, at)
      const show = (max: number, count: number): PlanCount => max === Infinity
        ? { limit: null, used: count, left: null }
        : { limit: max, used: count, left: Math.max(max - count, 0) }

      const monthly: Record<string, PlanCount> = {}
      for (const meter of names.monthly) {
        const { committed, reserved } = await metering.usage({ subject: { tenantId: owner, account: owner }, meter, at })
        monthly[meter] = show(amount('monthly', meter), Number(committed + reserved))
      }
      return {
        plan,
        until,
        features: Object.fromEntries([...names.features].map((name) => [name, has(name)])) as Record<Feature, boolean>,
        monthly: monthly as Record<Monthly, PlanCount>,
        limits: Object.fromEntries([...names.limits].map((name) => [name, show(amount('limits', name), used[name] ?? 0)])) as Record<Limit, PlanCount>,
        monthlyStartsAgain: monthOf(at).endsAt,
      }
    },
  }
}
