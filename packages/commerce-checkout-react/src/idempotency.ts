export type CheckoutRecord = {
  idempotencyKey: string
  orderId?: string
  clientSecret?: string
  mintCartVersion?: string | number
  /** The buyer paid for `orderId`, so the form stays away until the server knows how it ended. */
  submitted?: boolean
  /** A payment for `orderId` was sent, and nobody knows yet how it went: the page was left, or the connection dropped. */
  unclear?: boolean
}

export type PaymentOnItsWay = { orderId: string; submitted: boolean; unclear: boolean; mintCartVersion?: string | number }

const keyFor = (cartId: string): string => `checkout:${cartId}`
/** In `localStorage`, so that every tab knows of a payment that is on its way. It goes as soon as somebody knows how it ended. */
const payingKeyFor = (cartId: string): string => `checkout-paying:${cartId}`

function defaultMakeKey(): string {
  // Web-Crypto, host-agnostic. NO Math.random, NO Date.now-only keys.
  return crypto.randomUUID()
}

/** Read the persisted record for a cart, or null if absent/malformed. An order that any tab is paying for goes first. */
export function loadRecord(cartId: string): CheckoutRecord | null {
  return read(() => localStorage.getItem(payingKeyFor(cartId))) ?? read(() => sessionStorage.getItem(keyFor(cartId)))
}

function read(item: () => string | null | undefined): CheckoutRecord | null {
  try {
    const raw = item() ?? null
    if (raw === null) return null
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    const r = parsed as Record<string, unknown>
    if (typeof r.idempotencyKey !== 'string') return null
    return {
      idempotencyKey: r.idempotencyKey,
      orderId: typeof r.orderId === 'string' ? r.orderId : undefined,
      clientSecret: typeof r.clientSecret === 'string' ? r.clientSecret : undefined,
      mintCartVersion:
        typeof r.mintCartVersion === 'string' || typeof r.mintCartVersion === 'number'
          ? r.mintCartVersion
          : undefined,
      submitted: r.submitted === true || undefined,
      unclear: r.unclear === true || undefined,
    }
  } catch {
    return null
  }
}

/** Write the full record (mint-once survival across the 3DS redirect). */
export function persistRecord(cartId: string, record: CheckoutRecord): void {
  try {
    sessionStorage.setItem(keyFor(cartId), JSON.stringify(record))
  } catch {
    // sessionStorage unavailable (SSR / disabled) — degrade to in-memory-only; the key
    // still mints, it just won't survive a redirect. Never throw on a storage write.
  }
}

/** Keep in mind what is known about the payment, also after a reload and in the other tabs. */
export function markPayment(cartId: string, orderId: string, mark: Pick<CheckoutRecord, 'submitted' | 'unclear'>): void {
  const record = loadRecord(cartId)
  if (record?.orderId !== orderId) return
  const next: CheckoutRecord = { ...record, unclear: undefined, ...mark }
  persistRecord(cartId, next)
  try {
    if (next.submitted || next.unclear) localStorage.setItem(payingKeyFor(cartId), JSON.stringify({ ...next, clientSecret: undefined }))
    else localStorage.removeItem(payingKeyFor(cartId))
  } catch {
    /* This tab still knows. */
  }
}

/** The order that the buyer paid for, or may have paid for, in any tab, until somebody knows how it ended. */
export function paymentOnItsWay(cartId: string): PaymentOnItsWay | null {
  const record = loadRecord(cartId)
  if (!record?.orderId || (!record.submitted && !record.unclear)) return null
  return { orderId: record.orderId, submitted: !!record.submitted, unclear: !!record.unclear, mintCartVersion: record.mintCartVersion }
}

/** Drop the record — terminal-success, reset(), or cart-content invalidation. */
export function clearRecord(cartId: string): void {
  for (const remove of [() => sessionStorage.removeItem(keyFor(cartId)), () => localStorage.removeItem(payingKeyFor(cartId))]) {
    try {
      remove()
    } catch {
      /* no-op */
    }
  }
}

/**
 * Return the cart's existing key, or mint + persist a new one. Idempotent per cart:
 * repeated calls reuse the stored key (never regenerate per submit-click).
 */
export function ensureKey(cartId: string, makeKey: () => string = defaultMakeKey): string {
  const existing = loadRecord(cartId)
  if (existing) return existing.idempotencyKey
  const idempotencyKey = makeKey()
  persistRecord(cartId, { idempotencyKey })
  return idempotencyKey
}