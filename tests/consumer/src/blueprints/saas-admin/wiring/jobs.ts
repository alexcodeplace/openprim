/** What happens after the answer: emails, and the reports themselves. A timer calls `run` once a minute, and so can a request after it added a job. */
import { createJobs } from '@openprim/jobs'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import type { SignIn } from './auth.js'
import { projects, reports, type Db } from './db.js'
import type { Emails } from './mail.js'
import { plans } from './plans.js'
import type { Teams } from './teams.js'
import type { TeamWebhooks } from './webhooks.js'

export type JobDeps = { emails: Emails; signIn: SignIn; teams: Teams; webhooks: TeamWebhooks }

export function createAppJobs(db: Db, { emails, signIn: { auth }, teams, webhooks }: JobDeps) {
  return createJobs({
    db,
    handlers: {
      planStarted: {
        schema: z.object({ teamId: z.string() }),
        async run({ teamId }, job) {
          const team = await teams.getTenant(teamId)
          const owner = team && await auth.getUser({ userId: team.ownerId })
          if (owner) await emails.planStarted(owner.email, job.id)
        },
      },
      report: {
        schema: z.object({ reportId: z.string() }),
        async run({ reportId }) {
          const [report] = await db.select({ teamId: reports.teamId, projectId: projects.id, project: projects.name, createdAt: projects.createdAt })
            .from(reports).innerJoin(projects, eq(projects.id, reports.projectId)).where(eq(reports.id, reportId))
          if (!report) return // somebody deleted the project
          const { teamId, projectId } = report
          // The slow part of your app goes here.
          const content = `${report.project}, since ${report.createdAt.toISOString().slice(0, 10)}`
          const tellsOthers = await plans.can(db, teamId, 'integrations')
          // The report and the news about it are saved together. A second run finds it done.
          await db.transaction(async (tx) => {
            const made = await tx.update(reports).set({ content }).where(and(eq(reports.id, reportId), isNull(reports.content))).returning({ id: reports.id })
            if (made.length === 0 || !tellsOthers) return
            const event = { id: `report-${reportId}`, type: 'report.ready', tenantId: teamId, timestamp: new Date(), data: { reportId, projectId } } as const
            for (const write of webhooks.queueWrites([event])) await tx.execute(write)
          })
        },
      },
    },
  })
}

export type AppJobs = ReturnType<typeof createAppJobs>
