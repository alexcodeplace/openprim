/** What your app is about: a team keeps projects and makes reports of them. Each report counts against the plan. */
import { assertCan, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { and, desc, eq } from 'drizzle-orm'
import { record, teamOf } from './audit.js'
import { projects, reports, type Db } from './db.js'
import type { AppJobs } from './jobs.js'
import type { Plans } from './plans.js'

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/

export function createProjects(db: Db, { jobs, plans: { metering } }: { jobs: AppJobs; plans: Plans }) {
  return {
    async list(actor: Actor) {
      assertCan(actor, 'projects.read')
      return db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.teamId, teamOf(actor))).orderBy(desc(projects.createdAt))
    },

    async create(actor: Actor, name: string) {
      assertCan(actor, 'projects.write')
      const teamId = teamOf(actor)
      if (!name.trim() || name.length > 100) throw refusal('INVALID_INPUT', 422, 'name')
      return db.transaction(async (tx) => {
        const [project] = await tx.insert(projects).values({ teamId, name: name.trim() }).returning({ id: projects.id, name: projects.name })
        await record(tx, actor, 'project.created', ['project', project!.id])
        return project!
      })
    },

    /** `id` is a UUID from the caller, the same for every try. So a request that is sent twice makes one report and counts once. */
    async makeReport(actor: Actor, projectId: string, id: string) {
      assertCan(actor, 'reports.make')
      const teamId = teamOf(actor)
      if (!UUID.test(id)) throw refusal('INVALID_INPUT', 422, 'id')
      const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.teamId, teamId)))
      if (!project) throw refusal('NOT_FOUND', 404)
      await metering.use({ account: teamId, meter: 'reports', units: 1n, idempotencyKey: id }, () => db.transaction(async (tx) => {
        const added = await tx.insert(reports).values({ id, teamId, projectId }).onConflictDoNothing().returning({ id: reports.id })
        // An earlier try saved it, and stopped before it was counted.
        if (added.length === 0) return
        await jobs.add(tx, 'report', { reportId: id })
        await record(tx, actor, 'report.requested', ['report', id])
      }))
      return { id }
    },

    /** `content` is null until the job has made it. */
    async getReport(actor: Actor, id: string) {
      assertCan(actor, 'projects.read')
      const [report] = await db.select({ id: reports.id, projectId: reports.projectId, content: reports.content }).from(reports)
        .where(and(eq(reports.id, id), eq(reports.teamId, teamOf(actor))))
      if (!report) throw refusal('NOT_FOUND', 404)
      return report
    },
  }
}
