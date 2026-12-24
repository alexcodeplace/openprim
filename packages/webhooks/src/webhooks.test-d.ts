import type { TransactionalDatabase } from '@openprim/db'
import type { D1Client } from '@openprim/db/d1'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { createWebhooks, pushSchema, type WebhooksOptions, type WebhooksSchema } from './index.js'

/** The database of an app knows its own tables beside ours, and needs no cast. */
const projects = pgTable('projects', { id: text('id').primaryKey() })
type AppSchema = WebhooksSchema & { projects: typeof projects }

declare const postgres: TransactionalDatabase<AppSchema>
declare const d1: D1Client<AppSchema>
declare const alone: TransactionalDatabase<WebhooksSchema>
declare const rest: Omit<WebhooksOptions<'project.made'>, 'db'>

export const hooks = createWebhooks({ ...rest, db: postgres })
export const onD1 = createWebhooks({ ...rest, db: d1 })
export const asBefore: ReturnType<typeof createWebhooks<'project.made'>> = createWebhooks<'project.made'>({ ...rest, db: alone })
void pushSchema(postgres)
void hooks.queue([{ id: '1', type: 'project.made', timestamp: new Date(), data: {} }])
