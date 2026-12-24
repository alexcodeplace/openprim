/**
 * A SaaS app: people sign in, make a team and invite others. Each team has a plan with a limit for every month, and pays through Stripe. Its own
 * programs come in with an API key, and hear by webhook when something is ready.
 *
 * Four addresses are all that it needs. In the browser, `httpCalls('/api/app?team=…')` of `@openprim/util/calls/browser` speaks to the second one,
 * and the programs of a customer use the third one.
 */
import type { MailAdapter } from '@openprim/mail'
import { assertCan } from '@openprim/util/actor'
import { flag, handleCalls, listOf, maybe, oneOf, openWrite, read, text, write } from '@openprim/util/calls'
import { createApiKeys } from './api-keys.js'
import { listLog, record, teamOf } from './audit.js'
import { createSignIn } from './auth.js'
import { createBilling, type Payments } from './billing.js'
import type { Db } from './db.js'
import { createAppJobs } from './jobs.js'
import { createEmails } from './mail.js'
import { createCounter, plans } from './plans.js'
import { createProjects } from './projects.js'
import { createTeamCalls, createTeams } from './teams.js'
import { createTeamWebhooks, type WebhookOptions } from './webhooks.js'

const TEXTS = {
  PERMISSION_DENIED: 'You may not do this in this team.',
  NO_TEAM: 'Please choose a team.',
  NOT_FOUND: 'This does not exist.',
  SLUG_TAKEN: 'Another team has this address already.',
  ALREADY_MEMBER: 'This person is in your team already.',
  NOT_A_MEMBER: 'This person is not in your team.',
  NOT_THE_OWNER: 'Only the owner can do this.',
  LAST_OWNER: 'A team needs an owner. Please hand it over first.',
  INVALID_EMAIL: 'Please check the email address.',
  INVITATION_OVER: 'This link does not work any more. Please ask for a new one.',
  INVITATION_NOT_FOUND: 'This invitation is not open any more.',
  INVITATION_OTHER_ADDRESS: 'This invitation is for another email address. Please sign in with that one.',
  MEMBERSHIP_FROZEN: 'You may not come into this team at the moment.',
  PLAN_REQUIRED: 'This is part of the Pro plan.',
  PLAN_LIMIT: 'This team has no room for one more person.',
  QUOTA_EXHAUSTED: 'Your team has made all reports of this month.',
  RESERVATION_CONFLICT: 'This is being done right now.',
  ALREADY_SUBSCRIBED: 'Your team pays for the Pro plan already.',
  NO_SUBSCRIPTION: 'Your team has no subscription.',
  WEBHOOK_INVALID: 'Please check the name, the address and the events.',
  WEBHOOK_LIMIT: 'Your team has as many webhooks as it can have.',
  WEBHOOK_NOT_FOUND: 'This webhook does not exist.',
}

export type AppOptions = {
  /** The address of your app, such as `https://app.example.com`. */
  origin: string
  mail: MailAdapter
  /** `withStripe({ secretKey, webhookSecret, proPrice })` */
  payments: Payments
  webhooks: WebhookOptions
  secrets: { jwt: string; pepper: string }
  /** On Workers, `(work) => context.waitUntil(work)`. On a server of your own, `() => {}`. */
  background(work: Promise<void>): void
}

export function createApp(db: Db, { origin, mail, payments, webhooks: webhookOptions, secrets, background }: AppOptions) {
  const emails = createEmails(mail, origin)
  const signIn = createSignIn(db, { emails, origin, secrets, background })
  const counter = createCounter(db)
  const teams = createTeams(db)
  const webhooks = createTeamWebhooks(db, webhookOptions)
  const jobs = createAppJobs(db, { emails, signIn, teams, webhooks })
  const team = createTeamCalls(db, { teams, signIn, emails })
  const billing = createBilling(db, { payments, jobs, origin })
  const keys = createApiKeys(db, { teams })
  const work = createProjects(db, { jobs, counter })

  const reports = {
    projects: read({}, (_input, actor) => work.list(actor)),
    makeReport: write({ projectId: text, id: text }, ({ projectId, id }, actor) => work.makeReport(actor, projectId, id)),
    report: read({ id: text }, ({ id }, actor) => work.getReport(actor, id)),
  }

  /** The pages of the app. The address says which team it is about, and the team says what this person may do in it. */
  function pages(request: Request): Promise<Response> {
    return handleCalls(request, {
      origin,
      async actor(answer) {
        const user = await signIn.auth.getSession(request, answer)
        const teamId = new URL(request.url).searchParams.get('team')
        // Strangers get an actor who may do nothing.
        return user && teamId ? teams.actor(teamId, user.userId) : user
      },
      texts: TEXTS,
    }, {
      ...reports,
      createProject: write({ name: text }, ({ name }, actor) => work.create(actor, name)),

      myTeams: read({}, (_input, actor) => team.members.teamsOf(actor.userId)),
      createTeam: write({ name: text, slug: text }, ({ name, slug }, actor) => team.create(actor, name, slug)),
      members: read({}, (_input, actor) => team.members.list(actor)),
      removeMember: write({ userId: text }, ({ userId }, actor) => team.members.remove(actor, userId)),
      leaveTeam: write({}, (_input, actor) => team.members.leave(actor)),
      handOver: write({ userId: text, leave: flag }, ({ userId, leave }, actor) => team.members.handOver(actor, userId, leave ? { leave } : { roleKey: 'admin' })),

      invitations: read({}, (_input, actor) => team.invitations.list(actor)),
      invite: write({ email: text, role: oneOf('member', 'admin') }, ({ email, role }, actor) => team.invitations.invite(actor, { email, roleKey: role })),
      sendInvitationAgain: write({ id: text }, ({ id }, actor) => team.invitations.sendAgain(actor, id)),
      takeBackInvitation: write({ id: text }, ({ id }, actor) => team.invitations.takeBack(actor, id)),
      // For the page behind the link. It is no `read`, because the secret would be in the address then, and in the logs.
      findInvitation: openWrite({ secret: text }, ({ secret }) => team.invitations.find(secret)),
      join: write({ secret: text }, ({ secret }, actor) => team.join(actor, secret)),

      plan: read({}, async (_input, actor) => {
        const seats = (await team.members.list(actor)).filter(({ status }) => status === 'active').length
        return plans.overview(db, teamOf(actor), { metering: counter, used: { seats } })
      }),
      subscribe: write({}, (_input, actor) => billing.subscribe(actor)),
      refreshPlan: write({}, (_input, actor) => billing.refresh(actor)),
      cancelPlan: write({}, (_input, actor) => billing.cancel(actor)),

      keys: read({}, (_input, actor) => keys.list(actor)),
      issueKey: write({ name: text }, ({ name }, actor) => keys.issue(actor, name)),
      revokeKey: write({ id: text }, ({ id }, actor) => keys.revoke(actor, id)),

      webhooks: read({}, (_input, actor) => webhooks.list(actor)),
      addWebhook: write({ name: text, url: text, events: listOf(text) }, async (input, actor) => {
        assertCan(actor, 'webhooks.manage')
        await plans.assertCan(db, teamOf(actor), 'integrations')
        return db.transaction(async (tx) => {
          const added = await createTeamWebhooks(tx, webhookOptions).add(actor, input)
          await record(tx, actor, 'webhook.added', ['webhook', added.webhook.id])
          return added
        })
      }),
      removeWebhook: write({ id: text }, ({ id }, actor) => db.transaction(async (tx) => {
        await createTeamWebhooks(tx, webhookOptions).remove(actor, id)
        await record(tx, actor, 'webhook.removed', ['webhook', id])
      })),

      log: read({ cursor: maybe(text) }, ({ cursor }, actor) => listLog(db, actor, cursor)),
    })
  }

  /**
   * For the programs of a customer: `POST /api/v1?call=makeReport` with `{ projectId, id }`, and `GET /api/v1?call=report&input={"id":"…"}`. A key is no
   * person, so it gets only these calls, and not the one that makes a team.
   */
  const api = (request: Request): Promise<Response> =>
    handleCalls(request, { origin, actor: () => null, key: keys.actorOf, texts: TEXTS }, reports, { maxBytes: 16 * 1024 })

  const routes: Record<string, (request: Request) => Promise<Response>> = {
    '/api/auth': signIn.route, '/api/app': pages, '/api/v1': api, '/api/stripe': billing.webhook,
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
      await team.invitations.sendWaiting()
      await billing.check()
      // What a server held when it stopped in the middle.
      await counter.expireStale(new Date(), 1000)
    },
  }
}
