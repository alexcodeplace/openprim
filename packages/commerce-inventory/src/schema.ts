import { sql } from 'drizzle-orm'
import { check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

export const inventoryItem = pgTable('inventory_item', {
  skuId: uuid('sku_id').primaryKey(),
  vendorId: text('vendor_id'),
  quantityTotal: integer('quantity_total'),
  quantitySold: integer('quantity_sold').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const stockReservation = pgTable('stock_reservation', {
  id: uuid('id').primaryKey().defaultRandom(),
  skuId: uuid('sku_id').notNull(),
  qty: integer('qty').notNull(),
  holderRef: text('holder_ref').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  committedAt: timestamp('committed_at', { withTimezone: true, precision: 3 }),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  releasedAt: timestamp('released_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('uq_active_holder').on(table.skuId, table.holderRef)
    .where(sql`${table.consumedAt} IS NULL AND ${table.releasedAt} IS NULL`),
  index('ix_active_sku').on(table.skuId).where(sql`${table.consumedAt} IS NULL AND ${table.releasedAt} IS NULL`),
  check('stock_reservation_commit_check', sql`${table.committedAt} IS NULL OR ${table.committedAt} < ${table.expiresAt}`),
  index('stock_reservation_uncommitted_expiry_idx').on(table.expiresAt, table.id)
    .where(sql`${table.consumedAt} IS NULL AND ${table.releasedAt} IS NULL AND ${table.committedAt} IS NULL`),
])

export const inventorySchema = {
  inventoryItem,
  stockReservation,
}

export type InventorySchema = typeof inventorySchema
