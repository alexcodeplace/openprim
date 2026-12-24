import { createSessions, type Auth, type AuthOptions } from '../create-auth.js'
import type { Roles } from '../roles.js'
import type { EndSessionsOptions, KeepOneOptions, Principal } from '../types.js'
import { createCustomEngine, type CustomEngine, type CustomEngineConfig, type ListUsersOptions } from './engine.js'
import type { customAuthSchema } from './schema.js'

export type CustomAuthConfig<R extends Roles = Roles, S extends Record<string, unknown> = typeof customAuthSchema> =
  CustomEngineConfig<S> & Omit<AuthOptions<R>, 'getRoles'>

export type CustomAuth<Role extends string = string> = Auth<Role> & Pick<CustomEngine, 'getUser' | 'checkPassword' | 'keys'> & {
  /**
   * Signs a user in without a password, for example after a link by email, and puts the cookies into `answer`. Check first that it is really
   * this user.
   */
  startSession(userId: string, answer: Headers): Promise<Principal>
  /** Ends all sessions and keys of a user, on all devices. */
  endSessions(userId: string, options?: EndSessionsOptions): Promise<void>
  /** Sets a new password and ends all sessions and keys of the user. */
  setPassword(userId: string, password: string, options?: EndSessionsOptions): Promise<void>
  /**
   * Without a password, nobody can sign in with one until `setPassword`. Without roles, it is the role `user`, which gives nothing unless
   * it is on your list. Throws `EmailTakenError` for an address that is taken.
   */
  createUser(input: { email: string; password?: string; roles?: readonly Role[] }): Promise<{ userId: string }>
  listUsers(options?: ListUsersOptions<Role>): ReturnType<CustomEngine['listUsers']>
  setUserRoles(userId: string, roles: readonly Role[], options?: KeepOneOptions<Role>): Promise<void>
  /** Signs a user out everywhere and lets them in no more, until `enableUser`. */
  disableUser(userId: string, options?: KeepOneOptions<Role>): Promise<void>
  /** Lets a disabled user sign in again. What they were signed in with before stays ended. */
  enableUser(userId: string): Promise<void>
}

/** Sign-in with email and password, kept in your database. */
export function createCustomAuth<const R extends Roles, S extends Record<string, unknown> = typeof customAuthSchema>(
  config: CustomAuthConfig<R, S>,
): CustomAuth<keyof R & string> {
  const engine = createCustomEngine<S>(config)
  const { auth, start, roles } = createSessions(engine, { origin: config.origin, roles: config.roles, cookies: config.cookies })

  /** A role with a typing mistake would be saved, and give nothing. */
  function assertRoles(given: readonly (string | undefined)[]): void {
    const unknown = given.find((role) => role !== undefined && !roles.has(role))
    if (unknown !== undefined) throw new TypeError(`${JSON.stringify(unknown)} is not one of your roles`)
  }

  const { getUser, checkPassword, keys, endSessions, setPassword, listUsers, enableUser } = engine
  return {
    ...auth, getUser, checkPassword, keys, endSessions, setPassword, listUsers, enableUser,
    async startSession(userId, answer) {
      return start(await engine.startSession(userId), answer)
    },
    async createUser(input) {
      assertRoles(input.roles ?? [])
      return engine.createUser(input)
    },
    async setUserRoles(userId, given, options) {
      assertRoles([...given, options?.keepOne])
      return engine.setUserRoles(userId, given, options)
    },
    async disableUser(userId, options) {
      assertRoles([options?.keepOne])
      return engine.disableUser(userId, options)
    },
  }
}

export { countStalePasswordHashes, InvalidEngineConfigError, isPasswordHasherError, PasswordHasherError } from './engine.js'
export type { ListUsersOptions, PasswordHasher } from './engine.js'
export type { ServiceKey, ServiceKeys } from './service-token.js'
export { hashPassword, shouldUpgradeHash, verifyPassword } from './password.js'
export type { DeriveBitsFn, PepperBinding } from './password.js'
export { verifySession as verifyAccessToken } from './session.js'
export type { AccessClaims } from './session.js'
export { RefreshTransactionIsolationError } from './refresh.js'
export {
  authUsers,
  authUsersCreationSql,
  authUsersStatusMigrationSql,
  customAuthD1Sql,
  customAuthSchema,
  serviceTokens,
  serviceTokensCreationSql,
  userSessions,
  userSessionsCreationSql,
  userSessionsIndexesSql,
} from './schema.js'
export { pushSchema } from './migrate.js'
