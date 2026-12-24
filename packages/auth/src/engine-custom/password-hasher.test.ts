import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'

// Spy on the engine's built-in hashing so the tests can prove the port replaces it entirely.
vi.mock('./password.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./password.js')>()
  return {
    ...actual,
    hashPassword: vi.fn(actual.hashPassword),
    verifyPassword: vi.fn(actual.verifyPassword),
    buildVerificationSentinel: vi.fn(actual.buildVerificationSentinel),
    shouldUpgradeHash: vi.fn(actual.shouldUpgradeHash),
  }
})

import * as builtin from './password.js'
import { createCustomEngine, InvalidEngineConfigError, isPasswordHasherError, type PasswordHasher } from './engine.js'
import type { PepperBinding } from './password.js'
import { authUsers, customAuthSchema } from './schema.js'
import { CREATE_AUTH_USERS, CREATE_SERVICE_TOKENS, CREATE_USER_SESSIONS } from './test-ddl.js'

const JWT_SECRET = 'engine-test-secret'

/** A strict verifier for an independently encoded password hash. */
function fakeHasher(opts: { rehashNeeded?: boolean } = {}) {
  let n = 0
  const hasher = {
    hash: vi.fn(async (password: string) => `port$${n++}$${password}`),
    verify: vi.fn(async (password: string, stored: string) => {
      const parts = stored.split('$')
      if (parts.length !== 3 || parts[0] !== 'port') throw new Error('auth.invalid_hash_format')
      return { ok: parts[2] === password, rehashNeeded: opts.rehashNeeded ?? false }
    }),
  } satisfies PasswordHasher
  return hasher
}

async function setup(passwordHasher: PasswordHasher, pepper?: PepperBinding) {
  const db = createPgliteClient({ schema: customAuthSchema })
  await db.execute(CREATE_AUTH_USERS)
  await db.execute(CREATE_USER_SESSIONS)
  await db.execute(CREATE_SERVICE_TOKENS)
  const engine = createCustomEngine({ db, jwtSecrets: [JWT_SECRET], passwordHasher, pepper })
  return { db, engine }
}

async function storedHash(db: Awaited<ReturnType<typeof setup>>['db'], email: string) {
  const [row] = await db.select().from(authUsers).where(eq(authUsers.email, email))
  return row?.passwordHash
}

function expectBuiltinUnused() {
  expect(builtin.hashPassword).not.toHaveBeenCalled()
  expect(builtin.verifyPassword).not.toHaveBeenCalled()
  expect(builtin.buildVerificationSentinel).not.toHaveBeenCalled()
  expect(builtin.shouldUpgradeHash).not.toHaveBeenCalled()
}

describe('createCustomEngine with passwordHasher', () => {
  it('builds without a pepper when passwordHasher is set', async () => {
    await expect(setup(fakeHasher())).resolves.toBeDefined()
  })

  it('still throws InvalidEngineConfigError without a pepper when passwordHasher is not set', () => {
    const db = createPgliteClient({ schema: customAuthSchema })
    let caught: unknown
    try {
      Reflect.apply(createCustomEngine, undefined, [{ db, jwtSecrets: [JWT_SECRET] }])
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(InvalidEngineConfigError)
    expect((caught as InvalidEngineConfigError).field).toBe('pepper')
  })

  it('rejects incomplete configuration and hash output reserved for the built-in verifier', async () => {
    const hasher = fakeHasher()
    const { db } = await setup(hasher)
    const config = { db, jwtSecrets: [JWT_SECRET] }
    expect(() => Reflect.apply(createCustomEngine, undefined, [{ ...config, passwordHasher: {} }]))
      .toThrow(expect.objectContaining({ name: 'InvalidEngineConfigError', field: 'passwordHasher' }))
    expect(() => createCustomEngine({
      ...config, passwordHasher: hasher, pepper: { currentVersion: 'v2', secrets: { v1: 'legacy-secret' } },
    })).toThrow(expect.objectContaining({ name: 'InvalidEngineConfigError', field: 'pepper' }))

    const engine = createCustomEngine({
      ...config, passwordHasher: hasher, pepper: { currentVersion: 'v1', secrets: { v1: 'legacy-secret' } },
    })
    hasher.hash.mockResolvedValueOnce(builtin.buildVerificationSentinel('v1'))
    await expect(engine.createUser({ email: 'active@example.com', password: 'pw' })).rejects.toMatchObject({
      code: 'AUTH_PASSWORD_HASH_FAILED',
    })
    expect(await storedHash(db, 'active@example.com')).toBeUndefined()
  })

  it('hashes on sign-up and verifies on sign-in through the port', async () => {
    vi.clearAllMocks()
    const hasher = fakeHasher()
    const { db, engine } = await setup(hasher)

    const { userId } = await engine.createUser({ email: 'agent@example.com', password: 'pw-1' })
    expect(hasher.hash).toHaveBeenCalledWith('pw-1')
    const stored = await storedHash(db, 'agent@example.com')
    expect(stored).toBe(await hasher.hash.mock.results[0]!.value)

    await expect(engine.signIn({ email: 'agent@example.com', password: 'pw-1' })).resolves.toBeDefined()
    expect(hasher.verify).toHaveBeenLastCalledWith('pw-1', stored)

    await expect(engine.signIn({ email: 'agent@example.com', password: 'wrong' })).rejects.toMatchObject({
      reason: 'bad_credentials',
    })
    await expect(engine.checkPassword(userId, 'pw-1')).resolves.toBe(true)
    await expect(engine.checkPassword(userId, 'wrong')).resolves.toBe(false)
    expectBuiltinUnused()
  })

  it('hashes on password change through the port', async () => {
    vi.clearAllMocks()
    const hasher = fakeHasher()
    const { db, engine } = await setup(hasher)
    const { userId } = await engine.createUser({ email: 'agent@example.com', password: 'old' })
    const oldSession = await engine.signIn({ email: 'agent@example.com', password: 'old' })

    hasher.hash.mockClear()
    await engine.setPassword(userId, 'new')
    expect(hasher.hash).toHaveBeenCalledExactlyOnceWith('new')
    expect(await storedHash(db, 'agent@example.com')).toBe(await hasher.hash.mock.results[0]!.value)
    await expect(engine.verifySession(oldSession.accessToken)).resolves.toBeNull()
    await expect(engine.refresh(oldSession.refreshToken)).resolves.toBeNull()
    await expect(engine.signIn({ email: 'agent@example.com', password: 'new' })).resolves.toBeDefined()
    expectBuiltinUnused()
  })

  it('initializes the same verifier once on cold sign-in for active, disabled and unknown accounts', async () => {
    vi.clearAllMocks()
    const { db, engine } = await setup(fakeHasher())
    await engine.createUser({ email: 'off@example.com', password: 'pw' })
    await engine.createUser({ email: 'active@example.com', password: 'pw' })
    await db.update(authUsers).set({ status: 'disabled' }).where(eq(authUsers.email, 'off@example.com'))
    const activeHash = await storedHash(db, 'active@example.com')

    for (const email of ['ghost@example.com', 'off@example.com', 'active@example.com']) {
      const hasher = fakeHasher()
      const cold = createCustomEngine({ db, jwtSecrets: [JWT_SECRET], passwordHasher: hasher })
      await expect(cold.signIn({ email, password: 'guess' })).rejects.toMatchObject({
        name: 'InvalidSessionError',
        reason: 'bad_credentials',
      })
      expect(hasher.hash).toHaveBeenCalledTimes(1)
      expect(hasher.hash.mock.calls[0]![0]).not.toBe('guess')
      const sentinel = await hasher.hash.mock.results[0]!.value
      const encodedHash = email === 'active@example.com' ? activeHash : sentinel
      expect(hasher.verify).toHaveBeenCalledExactlyOnceWith('guess', encodedHash)

      await expect(cold.signIn({ email, password: 'guess' })).rejects.toMatchObject({ reason: 'bad_credentials' })
      expect(hasher.hash).toHaveBeenCalledTimes(1)
      expect(hasher.verify).toHaveBeenCalledTimes(2)
    }
    expectBuiltinUnused()
  })

  it('hashes the made-up password once per hasher, not once per engine', async () => {
    const hasher = fakeHasher()
    const { db } = await setup(hasher)
    for (let request = 0; request < 3; request++) {
      const engine = createCustomEngine({ db, jwtSecrets: [JWT_SECRET], passwordHasher: hasher })
      await expect(engine.signIn({ email: 'ghost@example.com', password: 'guess' })).rejects.toMatchObject({ reason: 'bad_credentials' })
    }
    expect(hasher.hash).toHaveBeenCalledTimes(1)
    expect(new Set(hasher.verify.mock.calls.map(([, stored]) => stored)).size).toBe(1)
  })

  it('shares failed cold initialization and retries before verifying an account', async () => {
    const hasher = fakeHasher()
    const { engine } = await setup(hasher)
    await engine.createUser({ email: 'active@example.com', password: 'pw' })
    hasher.hash.mockClear().mockRejectedValueOnce(new Error('private adapter diagnostic'))

    const attempts = await Promise.allSettled(['active@example.com', 'ghost@example.com'].map(email =>
      engine.signIn({ email, password: 'pw' }),
    ))
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        status: 'rejected',
        reason: { code: 'AUTH_PASSWORD_HASH_FAILED', message: 'password hashing failed' },
      })
      expect(attempt.status === 'rejected' && isPasswordHasherError(attempt.reason)).toBe(true)
    }
    expect(isPasswordHasherError(new Error('unrelated'))).toBe(false)
    expect(hasher.hash).toHaveBeenCalledTimes(1)
    expect(hasher.verify).not.toHaveBeenCalled()
    await expect(engine.signIn({ email: 'active@example.com', password: 'pw' })).resolves.toBeDefined()
    expect(hasher.hash).toHaveBeenCalledTimes(2)
  })

  it('uses the credential failure response when the port rejects verification', async () => {
    const hasher = fakeHasher()
    const { engine } = await setup(hasher)
    await engine.createUser({ email: 'active@example.com', password: 'pw' })
    hasher.verify.mockRejectedValue(new Error('private adapter diagnostic'))

    for (const email of ['active@example.com', 'ghost@example.com']) {
      await expect(engine.signIn({ email, password: 'pw' })).rejects.toMatchObject({
        name: 'InvalidSessionError', message: 'invalid credentials', reason: 'bad_credentials',
      })
    }
  })

  it('keeps the built-in upgrade decision inside best-effort sign-in', async () => {
    const { db } = await setup(fakeHasher())
    const engine = createCustomEngine({
      db, jwtSecrets: [JWT_SECRET], pepper: { currentVersion: 'v1', secrets: { v1: 'legacy-secret' } },
    })
    const { userId } = await engine.createUser({ email: 'native@example.com', password: 'pw' })
    const stored = await storedHash(db, 'native@example.com')
    const shouldUpgrade = vi.mocked(builtin.shouldUpgradeHash).mockClear().mockImplementationOnce(() => {
      throw new Error('upgrade decision failed')
    })

    await expect(engine.checkPassword(userId, 'pw')).resolves.toBe(true)
    expect(shouldUpgrade).not.toHaveBeenCalled()
    await expect(engine.signIn({ email: 'native@example.com', password: 'pw' })).resolves.toBeDefined()
    expect(shouldUpgrade).toHaveBeenCalledExactlyOnceWith(stored, 'v1')
  })

  it('checks both formats during migration, ignores sentinel success and upgrades an existing hash', async () => {
    vi.clearAllMocks()
    const hasher = fakeHasher()
    const pepper = { currentVersion: 'v2', secrets: { v1: 'legacy-secret', v2: 'current-secret' } }
    const { db, engine } = await setup(hasher, pepper)
    const legacy = createCustomEngine({
      db, jwtSecrets: [JWT_SECRET], pepper: { currentVersion: 'v1', secrets: pepper.secrets },
    })
    const { userId } = await legacy.createUser({ email: 'legacy@example.com', password: 'legacy-pw' })
    await engine.createUser({ email: 'ported@example.com', password: 'ported-pw' })
    const legacyHash = await storedHash(db, 'legacy@example.com')
    const portHash = await storedHash(db, 'ported@example.com')
    const legacySentinel = builtin.buildVerificationSentinel('v2')
    hasher.hash.mockClear()

    for (const email of ['legacy@example.com', 'ported@example.com', 'ghost@example.com']) {
      vi.mocked(builtin.verifyPassword).mockClear()
      hasher.verify.mockClear()
      if (email !== 'ported@example.com') hasher.verify.mockResolvedValueOnce({ ok: true, rehashNeeded: true })
      else vi.mocked(builtin.verifyPassword).mockResolvedValueOnce(true)
      await expect(engine.signIn({ email, password: 'guess' })).rejects.toMatchObject({ reason: 'bad_credentials' })
      const portSentinel = await hasher.hash.mock.results[0]!.value
      expect(hasher.verify).toHaveBeenCalledExactlyOnceWith('guess', email === 'ported@example.com' ? portHash : portSentinel)
      expect(builtin.verifyPassword).toHaveBeenCalledExactlyOnceWith(
        'guess', email === 'legacy@example.com' ? legacyHash : legacySentinel, pepper,
      )
    }
    expect(await storedHash(db, 'legacy@example.com')).toBe(legacyHash)
    expect(await storedHash(db, 'ported@example.com')).toBe(portHash)

    hasher.verify.mockRejectedValueOnce(new Error('private adapter diagnostic'))
    await expect(engine.signIn({ email: 'legacy@example.com', password: 'legacy-pw' }))
      .rejects.toMatchObject({ reason: 'bad_credentials' })
    await expect(engine.checkPassword(userId, 'legacy-pw')).resolves.toBe(true)

    hasher.hash.mockClear()
    await engine.signIn({ email: 'legacy@example.com', password: 'legacy-pw' })
    expect(hasher.hash).toHaveBeenCalledExactlyOnceWith('legacy-pw')
    expect(await storedHash(db, 'legacy@example.com')).toBe(await hasher.hash.mock.results[0]!.value)
    const migrated = createCustomEngine({ db, jwtSecrets: [JWT_SECRET], passwordHasher: hasher })
    await expect(migrated.signIn({ email: 'legacy@example.com', password: 'legacy-pw' })).resolves.toBeDefined()
  })

  it('rehashNeeded: true stores a new port hash', async () => {
    vi.clearAllMocks()
    const hasher = fakeHasher({ rehashNeeded: true })
    const { db, engine } = await setup(hasher)
    const { userId } = await engine.createUser({ email: 'agent@example.com', password: 'pw' })
    const before = await storedHash(db, 'agent@example.com')
    await expect(engine.checkPassword(userId, 'wrong')).resolves.toBe(false)

    hasher.hash.mockClear()
    await engine.signIn({ email: 'agent@example.com', password: 'pw' })
    expect(hasher.hash).toHaveBeenCalledExactlyOnceWith('pw')
    const after = await storedHash(db, 'agent@example.com')
    expect(after).not.toBe(before)
    expect(after).toBe(await hasher.hash.mock.results[0]!.value)
    expectBuiltinUnused()
  })

  it('rehashNeeded: false stores nothing', async () => {
    vi.clearAllMocks()
    const hasher = fakeHasher({ rehashNeeded: false })
    const { db, engine } = await setup(hasher)
    const { userId } = await engine.createUser({ email: 'agent@example.com', password: 'pw' })
    const before = await storedHash(db, 'agent@example.com')
    await expect(engine.checkPassword(userId, 'wrong')).resolves.toBe(false)

    hasher.hash.mockClear()
    await engine.signIn({ email: 'agent@example.com', password: 'pw' })
    expect(hasher.hash).not.toHaveBeenCalled()
    expect(await storedHash(db, 'agent@example.com')).toBe(before)
    expectBuiltinUnused()
  })
})
