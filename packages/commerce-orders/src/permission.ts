import { can, type Actor } from '@openprim/util/actor'

/** Whether somebody may see and change every order. */
export const managesOrders = (actor: Actor): boolean => Array.isArray(actor.capabilities) && can(actor, 'orders.manage')
