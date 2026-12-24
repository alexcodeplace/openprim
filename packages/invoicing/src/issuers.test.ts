import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { connectInvoiceIssuer, getInvoiceIssuer, listInvoiceIssuers, setInvoiceIssuerActive, pushInvoiceIssuersSchema,
  invoiceIssuersSchema, invoiceIssuerConnection, InvoiceIssuerError, isInvoiceIssuerError,
  type InvoiceIssuerKeyring, type InvoiceIssuerVerifier, type ConnectInvoiceIssuerInput } from './issuers.js'

const owner = { ownerRef: 'seller-one' }, foreign = { ownerRef: 'seller-two' }
const makeKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const key = makeKey(), nextKey = makeKey()
function keyring(): InvoiceIssuerKeyring { return { activeKeyId: 'v1', keys: { v1: key } } }
function request(operationId = 'issuer-one'): ConnectInvoiceIssuerInput {
  return { operationId, provider: 'fixture', credentials: { apiUser: 'example-user', apiPass: 'example-test-value' },
    currencies: ['USD', 'EUR'], languages: ['en', 'de'] }
}
function verifier() {
  const verify = vi.fn(async (_credentials: Readonly<Record<string,string>>) => ({ credentialRef: 'verified-account-reference' }))
  return { provider: { provider: 'fixture', verify } satisfies InvoiceIssuerVerifier, verify }
}
let db: ReturnType<typeof createPgliteClient<typeof invoiceIssuersSchema>>
beforeAll(async () => { db = createPgliteClient({ schema: invoiceIssuersSchema }); await pushInvoiceIssuersSchema(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE invoice_issuer_connection`) })
afterAll(async () => { await db?.$client.close() })

describe('invoice issuer connections', () => {
  it('verifies access and persists no plaintext credential in its public or storage projection', async () => {
    const { provider, verify } = verifier(), input = request()
    const saved = await connectInvoiceIssuer(db, owner, keyring(), provider, input)
    expect(verify).toHaveBeenCalledExactlyOnceWith(input.credentials)
    expect(saved).toMatchObject({ ownerRef: owner.ownerRef, provider: 'fixture', operationId: input.operationId,
      currencies: ['EUR', 'USD'], languages: ['de', 'en'], active: true, credentialRef: 'verified-account-reference' })
    expect(saved.verifiedAt).toBeInstanceOf(Date)
    const [row] = await db.select().from(invoiceIssuerConnection)
    expect(JSON.stringify(row)).not.toContain(input.credentials.apiPass)
    expect(JSON.stringify(row)).not.toContain(input.credentials.apiUser)
    expect(saved).not.toHaveProperty('credentialEnvelope')
    expect(saved).not.toHaveProperty('keyId')
  })

  it('replays canonical input without another verification or implicit reactivation', async () => {
    const { provider, verify } = verifier()
    const saved = await connectInvoiceIssuer(db, owner, keyring(), provider, request())
    const inactive = await db.transaction(tx => setInvoiceIssuerActive(tx, owner, saved.id, false))
    const reordered = { ...request(), credentials: { apiPass: 'example-test-value', apiUser: 'example-user' },
      currencies: ['EUR', 'USD'], languages: ['de', 'en'] }
    expect(await connectInvoiceIssuer(db, owner, keyring(), provider, reordered)).toEqual(inactive)
    await expect(connectInvoiceIssuer(db, owner, keyring(), provider, { ...request(), currencies: ['GBP'] }))
      .rejects.toMatchObject({ code: 'ISSUER_CONFLICT' })
    expect(verify).toHaveBeenCalledTimes(1)
    expect(await db.select().from(invoiceIssuerConnection)).toHaveLength(1)
  })

  it('retains historical keys across rotation and fails explicitly when an original key is unavailable', async () => {
    const { provider, verify } = verifier()
    const first = await connectInvoiceIssuer(db, owner, keyring(), provider, request())
    const rotated = { activeKeyId: 'v2', keys: { v1: key, v2: nextKey } }
    expect(await connectInvoiceIssuer(db, owner, rotated, provider, request())).toEqual(first)
    await connectInvoiceIssuer(db, owner, rotated, provider, request('second'))
    await expect(connectInvoiceIssuer(db, owner, { activeKeyId: 'v2', keys: { v2: nextKey } }, provider, request()))
      .rejects.toMatchObject({ code: 'ISSUER_KEY_UNAVAILABLE', publicError: null })
    expect(verify).toHaveBeenCalledTimes(2)
  })

  it('rejects the wrong decryption key and cross-owner reuse of a valid encrypted envelope', async () => {
    const { provider } = verifier()
    const first = await connectInvoiceIssuer(db, owner, keyring(), provider, request())
    await expect(connectInvoiceIssuer(db, owner, { activeKeyId: 'v1', keys: { v1: nextKey } }, provider, request()))
      .rejects.toMatchObject({ code: 'ISSUER_INTEGRITY', message: 'ISSUER_INTEGRITY' })
    const other = await connectInvoiceIssuer(db, foreign, keyring(), provider, request())
    const [original] = await db.select().from(invoiceIssuerConnection).where(eq(invoiceIssuerConnection.id, first.id))
    await db.update(invoiceIssuerConnection).set({ credentialEnvelope: original!.credentialEnvelope })
      .where(eq(invoiceIssuerConnection.id, other.id))
    await expect(connectInvoiceIssuer(db, foreign, keyring(), provider, request())).rejects.toMatchObject({ code: 'ISSUER_INTEGRITY' })
  })

  it('scopes every read, activation and cursor to the original owner', async () => {
    const { provider } = verifier()
    const first = await connectInvoiceIssuer(db, owner, keyring(), provider, request())
    const second = await connectInvoiceIssuer(db, owner, keyring(), provider, request('second'))
    await connectInvoiceIssuer(db, foreign, keyring(), provider, request())
    expect(await getInvoiceIssuer(db, foreign, first.id)).toBeNull()
    expect(await getInvoiceIssuer(db, owner, crypto.randomUUID())).toBeNull()
    await expect(db.transaction(tx => setInvoiceIssuerActive(tx, foreign, first.id, false))).rejects.toMatchObject({ code: 'ISSUER_NOT_FOUND' })
    const page = await listInvoiceIssuers(db, owner, { limit: 1 })
    const next = await listInvoiceIssuers(db, owner, { limit: 1, cursor: page.nextCursor! })
    expect(new Set([...page.items, ...next.items].map(item => item.id))).toEqual(new Set([first.id, second.id]))
    expect(next.nextCursor).toBeNull()
  })

  it('copies input and captures the provider method before waiting', async () => {
    const input = request(), keys = keyring(), replacement = vi.fn(async () => ({ credentialRef: 'replacement' }))
    let release: (() => void) | undefined
    const waiting = new Promise<void>(resolve => { release = resolve })
    const provider: InvoiceIssuerVerifier = { provider: 'fixture', async verify(credentials) {
      await waiting
      expect(credentials.apiPass).toBe('example-test-value')
      return { credentialRef: 'original' }
    } }
    const pending = connectInvoiceIssuer(db, owner, keys, provider, input)
    provider.verify = replacement
    input.credentials = { apiUser: 'changed', apiPass: 'changed' }
    input.currencies = ['GBP']
    keys.activeKeyId = 'missing'
    release!()
    expect(await pending).toMatchObject({ credentialRef: 'original', currencies: ['EUR', 'USD'] })
    expect(replacement).not.toHaveBeenCalled()
  })

  it('isolates provider-owned credential mutation from the retained request', async () => {
    const provider: InvoiceIssuerVerifier = { provider: 'fixture', async verify(credentials) {
      (credentials as Record<string,string>).apiPass = 'provider-local-change'
      return { credentialRef: 'original' }
    } }
    const input = request()
    const saved = await connectInvoiceIssuer(db, owner, keyring(), provider, input)
    expect(input.credentials.apiPass).toBe('example-test-value')
    expect(await connectInvoiceIssuer(db, owner, keyring(), provider, request())).toEqual(saved)
  })

  it('redacts failed credential checks and rejects invalid verification responses without storing a connection', async () => {
    const provider: InvoiceIssuerVerifier = { provider: 'fixture', async verify() { throw new Error('provider-private-detail') } }
    await expect(connectInvoiceIssuer(db, owner, keyring(), provider, request()))
      .rejects.toMatchObject({ code: 'ISSUER_VERIFICATION_FAILED', message: 'ISSUER_VERIFICATION_FAILED' })
    provider.verify = async () => ({ credentialRef: '' })
    await expect(connectInvoiceIssuer(db, owner, keyring(), provider, request())).rejects.toMatchObject({ code: 'ISSUER_VERIFICATION_FAILED' })
    expect(await db.select().from(invoiceIssuerConnection)).toHaveLength(0)
  })

  it('validates credentials, key configuration and complete bounded arrays before provider calls', async () => {
    const { provider, verify } = verifier()
    const invalid = [{ ...request(), credentials: {} }, { ...request(), credentials: { value: '' } },
      { ...request(), currencies: new Array<string>(1) }, { ...request(), currencies: ['usd'] },
      { ...request(), currencies: ['USD','USD'] }, { ...request(), languages: [] }, { ...request(), provider: 'other' }]
    for (const value of invalid) await expect(connectInvoiceIssuer(db, owner, keyring(), provider, value)).rejects.toMatchObject({ code: 'ISSUER_INVALID_INPUT' })
    for (const keys of [{ activeKeyId: 'missing', keys: { v1: key } }, { activeKeyId: 'v1', keys: { v1: '' } },
      { activeKeyId: 'v1', keys: { v1: btoa('short') } }]) {
      await expect(connectInvoiceIssuer(db, owner, keys, provider, request())).rejects.toMatchObject({ code: 'ISSUER_INVALID_INPUT' })
    }
    expect(verify).not.toHaveBeenCalled()
  })

  it('rejects inherited credential records and oversized data without invoking the verifier', async () => {
    const { provider, verify } = verifier()
    const inherited = Object.create({ inherited: 'not-an-own-credential' }) as Record<string, string>
    inherited.apiPass = 'value'
    const oversized = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`field${index}`, 'x'.repeat(4096)]))
    for (const credentials of [inherited, oversized]) {
      await expect(connectInvoiceIssuer(db, owner, keyring(), provider, { ...request(), credentials })).rejects.toMatchObject({ code: 'ISSUER_INVALID_INPUT' })
    }
    expect(verify).not.toHaveBeenCalled()
  })

  it('rolls back a failed storage write and returns only a stable safe error', async () => {
    await db.execute(sql`CREATE FUNCTION fail_issuer_connection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'storage-fixture-private-detail'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_issuer_connection BEFORE INSERT ON invoice_issuer_connection FOR EACH ROW EXECUTE FUNCTION fail_issuer_connection()`)
    try {
      await expect(connectInvoiceIssuer(db, owner, keyring(), verifier().provider, request())).rejects.toMatchObject({ code: 'ISSUER_INTEGRITY', message: 'ISSUER_INTEGRITY' })
      expect(await db.select().from(invoiceIssuerConnection)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_issuer_connection ON invoice_issuer_connection`)
      await db.execute(sql`DROP FUNCTION fail_issuer_connection()`)
    }
    expect((await connectInvoiceIssuer(db, owner, keyring(), verifier().provider, request())).active).toBe(true)
  })

  it('requires authentic activation transactions and a real boolean state', async () => {
    const saved = await connectInvoiceIssuer(db, owner, keyring(), verifier().provider, request())
    await expect(setInvoiceIssuerActive(db as unknown as PostgresTransaction<typeof invoiceIssuersSchema>, owner, saved.id, false))
      .rejects.toSatisfy(isTransactionCapabilityError)
    await expect(db.transaction(tx => setInvoiceIssuerActive(tx, owner, saved.id, 'false' as unknown as boolean)))
      .rejects.toMatchObject({ code: 'ISSUER_INVALID_INPUT' })
    expect((await getInvoiceIssuer(db, owner, saved.id))?.active).toBe(true)
  })

  it('reads what earlier versions saved, and saves new secrets in a table of theirs', async () => {
    const saved = await connectInvoiceIssuer(db, owner, keyring(), verifier().provider, request())
    const [row] = await db.select().from(invoiceIssuerConnection)
    expect(row!.credentialEnvelope).toMatch(/^v1\./)
    // Earlier versions saved the same text without the names of the key and the owner, and allowed nothing else.
    const envelope = { version: 1, issuerId: row!.id, ownerRef: row!.ownerRef, provider: row!.provider, keyId: 'v1',
      request: { ...request(), credentials: { apiPass: 'example-test-value', apiUser: 'example-user' }, currencies: ['EUR', 'USD'], languages: ['de', 'en'] },
      credentialRef: row!.credentialRef, verifiedAt: row!.verifiedAt.toISOString(), createdAt: row!.createdAt.toISOString() }
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const raw = await crypto.subtle.importKey('raw', Uint8Array.from(atob(key), (char) => char.charCodeAt(0)), 'AES-GCM', false, ['encrypt'])
    const text = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, raw, new TextEncoder().encode(JSON.stringify(envelope))))
    await db.update(invoiceIssuerConnection).set({ credentialEnvelope: btoa(String.fromCharCode(...iv, ...text)) })
    await db.execute(sql`ALTER TABLE invoice_issuer_connection DROP CONSTRAINT invoice_issuer_secret_check,
      ADD CONSTRAINT invoice_issuer_envelope_check CHECK (credential_envelope ~ '^[A-Za-z0-9+/]+={0,2}$')`)

    await pushInvoiceIssuersSchema(db)
    const { provider, verify } = verifier()
    expect(await connectInvoiceIssuer(db, owner, { activeKeyId: 'v2', keys: { v1: key, v2: nextKey } }, provider, request())).toEqual(saved)
    expect(verify).not.toHaveBeenCalled()
    expect((await connectInvoiceIssuer(db, owner, { activeKeyId: 'v2', keys: { v1: key, v2: nextKey } }, provider, request('second'))).active).toBe(true)
  })

  it('preserves original ciphertext and metadata through migration replay and uses structural errors', async () => {
    const saved = await connectInvoiceIssuer(db, owner, keyring(), verifier().provider, request())
    const rows = await db.select().from(invoiceIssuerConnection)
    await pushInvoiceIssuersSchema(db); await pushInvoiceIssuersSchema(db)
    expect(await db.select().from(invoiceIssuerConnection)).toEqual(rows)
    expect(await getInvoiceIssuer(db, owner, saved.id)).toEqual(saved)
    const error = new InvoiceIssuerError('ISSUER_INVALID_INPUT', 'input')
    expect(isInvoiceIssuerError(error)).toBe(true)
    expect(isInvoiceIssuerError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isInvoiceIssuerError({ name: error.name, code: 'OTHER', httpStatus: 422, message: '' })).toBe(false)
    expect(isInvoiceIssuerError(null)).toBe(false)
  })
})
