import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Querier } from '@openprim/db'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { expect, it } from 'vitest'
import { addMenuItem, createMenu, getMenuTree, menusMigrationSql, type MenusSchema } from './index.js'

it('adds a relative navigation link on SQLite', async () => {
  const sqlite = new DatabaseSync(':memory:')
  try {
    sqlite.exec(menusMigrationSql())
    const sqliteDb = drizzle(async (query, parameters: (SQLInputValue | boolean)[], method) => {
      const statement = sqlite.prepare(query)
      const values = parameters.map(value => typeof value === 'boolean' ? Number(value) : value)
      if (method === 'run') {
        statement.run(...values)
        return { rows: [] }
      }
      return { rows: statement.all(...values).map(row => Object.values(row)) }
    })
    const db = {
      select: sqliteDb.select.bind(sqliteDb),
      insert: sqliteDb.insert.bind(sqliteDb),
    } as unknown as Querier<MenusSchema>
    const admin = { userId: 'admin', capabilities: ['menus.manage'] }
    const menu = await createMenu(db, admin, { key: 'primary', label: 'Primary' })
    const target = { kind: 'url' as const, url: '/contact' }
    const item = await addMenuItem(db, admin, menu.id, { label: 'Contact', target })
    expect(await getMenuTree(db, menu.key)).toMatchObject({
      items: [{ id: item.id, label: 'Contact', url: '/contact', position: 0 }],
    })
  } finally {
    sqlite.close()
  }
})
