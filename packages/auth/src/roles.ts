/**
 * The roles, lowest first, each with what it adds to the ones before it:
 * `{ viewer: ['content.read'], editor: ['content.publish'], admin: ['users.manage'] }`.
 */
export type Roles = Readonly<Record<string, readonly string[]>>

export type RoleList = {
  has(role: string): boolean
  /** The roles of somebody who has `held`, the lower ones included, lowest first. A role that is not on the list gives nothing. */
  rolesOf(held: readonly string[]): string[]
  capabilitiesOf(held: readonly string[]): string[]
}

/** The roles of a user as the database keeps them, a JSON list. What can't be read gives nothing. */
export function parseRoles(stored: string): string[] {
  try {
    const roles: unknown = JSON.parse(stored)
    return Array.isArray(roles) ? roles.filter((role): role is string => typeof role === 'string') : []
  } catch {
    return []
  }
}

export function createRoles(roles: Roles): RoleList {
  const names = Object.keys(roles)
  if (names.length === 0) throw new TypeError('roles needs at least one role')
  // JavaScript puts names that are numbers first, so they would lose their place.
  const wrong = names.find((name) => name.trim() === '' || /^\d+$/.test(name))
  if (wrong !== undefined) throw new TypeError(`a role can not be called ${JSON.stringify(wrong)}`)
  const rolesOf = (held: readonly string[]) => names.slice(0, Math.max(-1, ...held.map((role) => names.indexOf(role))) + 1)
  return {
    has: (role) => names.includes(role),
    rolesOf,
    capabilitiesOf: (held) => [...new Set(rolesOf(held).flatMap((role) => roles[role]!))],
  }
}
