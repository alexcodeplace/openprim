import { PGlite } from '@electric-sql/pglite'
import { createJobs, jobsSchema, pushSchema, type JobsSchema } from '@openprim/jobs'
import type { Querier } from '@openprim/db'
import { drizzle } from 'drizzle-orm/pglite'

export const CLEANUP_JOB = 'member.suspend.cleanup'

export type CleanupPayload = { tenantId: string; userId: string }

/** What an app writes with Zod or Valibot. */
const cleanupSchema = {
  '~standard': {
    version: 1 as const,
    vendor: 'saas-admin-blueprint',
    validate: (value: unknown) => ({ value: value as CleanupPayload }),
    types: undefined as unknown as { input: CleanupPayload; output: CleanupPayload },
  },
}

/** The jobs of this example, in a database of their own. `cleaned` gets every member whose clean-up ran. */
export async function createCleanupJobs(cleaned: string[]) {
  const db = drizzle(new PGlite(), { schema: jobsSchema }) as unknown as Querier<JobsSchema>
  await pushSchema(db)
  const jobs = createJobs({
    db,
    handlers: { [CLEANUP_JOB]: { schema: cleanupSchema, run: ({ userId }) => { cleaned.push(userId) } } },
  })
  return { add: (payload: CleanupPayload) => jobs.add(db, CLEANUP_JOB, payload), run: jobs.run }
}
