import type { RbacAdapter, RoleMap } from './index.js'

/** What each role may do, whether the app wrote a list or keeps the roles in its database. */
export function rolesOf(roles: RoleMap | RbacAdapter): RbacAdapter {
  if (typeof roles.resolveCapabilities === 'function') return roles as RbacAdapter
  const map = roles as RoleMap
  // Only the roles in the map: every object also has a `constructor`.
  return { resolveCapabilities: async ({ roleKey }) => Object.hasOwn(map, roleKey) ? [...map[roleKey]!] : [] }
}

/** False only when the app wrote a list, and this role is not on it. */
export const mayExist = (roles: RoleMap | RbacAdapter, roleKey: string): boolean =>
  typeof roles.resolveCapabilities === 'function' || Object.hasOwn(roles, roleKey)
