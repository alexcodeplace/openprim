import { type Actor, can, system } from '@openprim/util/actor'

/** Who calls, looked at once. It can go on to another call, which looks for its own permission. */
export type Caller = Actor & { readonly isAdmin: boolean }

/** `uuid` checks the ID of a person. The system has none, so what saves who did it asks `uuid` again. */
export function callerOf(value: Actor, permission: 'orders.manage' | 'vendors.manage' | 'affiliate.manage', uuid: (value: unknown, field: string) => string): Caller {
  const isAdmin = Array.isArray(value.capabilities) && can(value, permission)
  return { ...value, userId: isAdmin && value.userId === system.userId ? value.userId : uuid(value.userId, 'actor.userId'), isAdmin }
}
