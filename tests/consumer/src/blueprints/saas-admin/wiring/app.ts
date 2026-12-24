/**
 * A SaaS app: people sign in, make a team and invite others. Each team has a plan with a limit for every month, and pays through PayPal. Its own
 * programs come in with an API key, and hear by webhook when something is ready.
 *
 * Four addresses are all that it needs. In the browser, `httpCalls('/api/app?team=…')` of `@openprim/util/calls/browser` speaks to the second one.
 */
import type { MailAdapter } from '@openprim/mail'
import { assertCan } from '@openprim/util/actor'
import { handleCalls, listOf, maybe, oneOf, openWrite, read, refusal, shape, text, write } from '@openprim/util/calls'
import { errorResponse } from '@openprim/util/errors'
import { readBoundedText } from '@openprim/util/outbound-fetch'
import { createApiKeys } from './api-keys.js'
import { listLog, record, teamOf } from './audit.js'
import { createSignIn } from './auth.js'
import { createBilling, type Payments } from './billing.js'
import type { Db } from './db.js'
import { createAppJobs } from './jobs.js'
import { createEmails } from './mail.js'
import { createPlans } from './plans.js'
import { createProjects } from './projects.js'
import { createTeamCalls, createTeams, INVITED_ROLES } from './teams.js'
import { createTeamWebhooks, type WebhookOptions } from './webhooks.js'

const TEXTS = {
  INTERNAL: 'Something went wrong. Please try again.',
  INVALID_REQUEST: 'We could not read this. Please try again.',
  INVALID_INPUT: 'Please check what you entered.',
  INVALID_KEY: 'This API key does not work.',
  PERMISSION_DENIED: 'You may not do this in this team.',
  NO_TEAM: 'Please choose a team.',
  NOT_FOUND: 'This does not exist.',
  SLUG_TAKEN: 'Another team has this address already.',
  ALREADY_MEMBER: 'This person is in your team already.',
  LINK_OVER: 'This link does not work any more. Please ask for a new one.',
  NOT_A_MEMBER: 'You are not invited to this team any more.',
  MEMBERSHIP_FROZEN: 'You may not come into this team at the moment.',
  PLAN_REQUIRED: 'This is part of the Pro plan.',
  QUOTA_EXHAUSTED: 'Your team has made all reports of this month.',
  RESERVATION_CONFLICT: 'This is being done right now.',
  ALREADY_SUBSCRIBED: 'Your team pays for the Pro plan already.',
  NOT_SUBSCRIBED: 'Your team has no subscription.',
  WEBHOOK_INVALID: 'Please check the name, the address and the events.',
  WEBHOOK_LIMIT: 'Your team has as many webhooks as it can have.',
  WEBHOOK_NOT_FOUND: 'This webhook does not exist.',
}

export type AppOptions = {
  /** The address of your app, such as `https://app.example.com`. */
  origin: string
  mail: MailAdapter
  payments: Payments
  /** The ID of the monthly plan that you made at PayPal. */
  proPlanId: string
  webhooks: WebhookOptions
  secrets: { jwt: string; pepper: string }
  /** On Workers, `(work) => context.waitUntil(work)`. On a server of your own, `() => {}`. */
  background(work: Promise<void>): void
}

export function createApp(db: Db, { origin, mail, payments, proPlanId, webhooks: webhookOptions, secrets, background }: AppOptions) {
  const emails = createEmails(mail, origin)
  const signIn = createSignIn(db, { emails, origin, secrets, background })
  const plans = createPlans(db)
  const teams = createTeams(db)
  const webhooks = createTeamWebhooks(db, webhookOptions)
  const jobs = createAppJobs(db, { emails, plans, signIn, teams, webhooks })
  const team = createTeamCalls(db, { teams, signIn, jobs })
  const billing = createBilling(db, { payments, jobs, origin, proPlanId })
  const keys = createApiKeys(db, { plans, teams })
  const work = createProjects(db, { jobs, plans })

  /** The pages of the app. The address says which team it is about, and the team says what this person may do in it. */
  function pages(request: Request): Promise<Response> {
    let headers: Headers
    return handleCalls(request, {
      origin,
      async actor(answer) {
        headers = answer
        const user = await signIn.auth.getSession(request, answer)
        const teamId = new URL(request.url).searchParams.get('team')
        // Strangers get an actor who may do nothing.
        return user && teamId ? teams.actor(teamId, user.userId) : user
      },
      texts: TEXTS,
    }, {
      myTeams: read({}, (_input, actor) => team.listOf(actor)),
      createTeam: write({ name: text, slug: text }, ({ name, slug }, actor) => team.create(actor, name, slug)),
      join: openWrite({ team: text, secret: text }, async ({ team: teamId, secret }) => {
        const { userId, isNew } = await team.join(teamId, secret)
        if (isNew) await signIn.auth.startSession(userId, headers)
        // Send everybody else to the sign-in page.
        return { signedIn: isNew }
      }),
      members: read({}, (_input, actor) => team.listMembers(actor)),
      invite: write({ email: text, role: oneOf(...INVITED_ROLES) }, ({ email, role }, actor) => team.invite(actor, email, role)),
      removeMember: write({ userId: text }, ({ userId }, actor) => team.remove(actor, userId)),

      projects: read({}, (_input, actor) => work.list(actor)),
      createProject: write({ name: text }, ({ name }, actor) => work.create(actor, name)),
      makeReport: write({ projectId: text, id: text }, ({ projectId, id }, actor) => work.makeReport(actor, projectId, id)),
      report: read({ id: text }, ({ id }, actor) => work.getReport(actor, id)),

      plan: read({}, (_input, actor) => {
        assertCan(actor, 'projects.read')
        return plans.show(teamOf(actor))
      }),
      subscribe: write({}, (_input, actor) => billing.subscribe(actor)),
      cancelPlan: write({}, (_input, actor) => billing.cancel(actor)),

      keys: read({}, (_input, actor) => keys.list(actor)),
      issueKey: write({}, (_input, actor) => keys.issue(actor)),
      revokeKey: write({ id: text }, ({ id }, actor) => keys.revoke(actor, id)),

      webhooks: read({}, (_input, actor) => webhooks.list({ ...actor, tenantId: teamOf(actor) })),
      addWebhook: write({ name: text, url: text, events: listOf(text) }, async (input, actor) => {
        assertCan(actor, 'webhooks.manage')
        await plans.needIntegrations(teamOf(actor))
        return db.transaction(async (tx) => {
          const added = await createTeamWebhooks(tx, webhookOptions).add(actor, input)
          await record(tx, actor, 'webhook.added', ['webhook', added.webhook.id])
          return added
        })
      }),
      removeWebhook: write({ id: text }, ({ id }, actor) => db.transaction(async (tx) => {
        await createTeamWebhooks(tx, webhookOptions).remove({ ...actor, tenantId: teamOf(actor) }, id)
        await record(tx, actor, 'webhook.removed', ['webhook', id])
      })),

      log: read({ cursor: maybe(text) }, ({ cursor }, actor) => listLog(db, actor, cursor)),
    })
  }

  /** For the programs of a customer: `POST /api/v1/reports` with `{ projectId, id }`, and `GET /api/v1/reports?id=…`. */
  async function api(request: Request): Promise<Response> {
    try {
      const actor = await keys.actorOf(request)
      if (request.method === 'GET') return Response.json(await work.getReport(actor, new URL(request.url).searchParams.get('id') ?? ''))
      if (request.method !== 'POST') throw refusal('INVALID_REQUEST', 405)
      let body: unknown
      try {
        body = JSON.parse(await readBoundedText(new Response(request.body), { maxBytes: 16 * 1024 }))
      } catch {
        throw refusal('INVALID_REQUEST', 400)
      }
      const { projectId, id } = shape({ projectId: text, id: text })(body, '')
      return Response.json(await work.makeReport(actor, projectId, id), { status: 202 })
    } catch (error) {
      return errorResponse(error, TEXTS)
    }
  }

  const routes: Record<string, (request: Request) => Promise<Response>> = {
    '/api/auth': signIn.route, '/api/app': pages, '/api/v1/reports': api, '/api/paypal': billing.webhook,
  }
  return {
    fetch: async (request: Request): Promise<Response> => {
      const { pathname } = new URL(request.url)
      return (Object.hasOwn(routes, pathname) ? await routes[pathname]?.(request) : undefined) ?? new Response(null, { status: 404 })
    },
    /** Every minute, from a cron job. */
    async timer(): Promise<void> {
      await jobs.run()
      await webhooks.deliver()
      // What a server held when it stopped in the middle.
      await plans.metering.expireStale(new Date(), 1000)
    },
  }
}
