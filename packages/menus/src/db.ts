import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import type { MenusSchema } from './schema.js'

/** A PostgreSQL client or transaction, or a D1 client. */
export type MenusDb = PortableQuerier<MenusSchema>

/** The queries mean the same on both databases, so they are written once, with the types of PostgreSQL. */
export const on = (db: MenusDb) => db as Querier<MenusSchema>
