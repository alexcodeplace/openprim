// Scheduling, cancelling and a batch inside workerd, against the fake providers in vitest.cloudflare.config.ts.
import { expect, it } from 'vitest'
import { resendBatch } from './batch/resend.js'
import { brevoScheduler, resendScheduler, sendgridScheduler } from './schedule.js'

const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Body' }

it.each([
  ['resend', resendScheduler('re_workerd_ok'), /^workerd-message$/],
  ['brevo', brevoScheduler('workerd'), /^[0-9a-f-]{36}$/],
  ['sendgrid', sendgridScheduler('workerd'), /^WorkerdBatch$/],
] as const)('%s schedules and cancels', async (provider, later, cancelId) => {
  const scheduled = await later.schedule(message, new Date(Date.now() + 3_600_000))
  expect(scheduled).toMatchObject({ provider, cancelId: expect.stringMatching(cancelId) })
  await expect(later.cancel(scheduled.cancelId)).resolves.toBeUndefined()
})

it('Resend takes a batch', async () => {
  const results = await resendBatch('re_workerd_ok').send([message, message, message])
  expect(results.map((result) => (result.ok ? result.id : result.error.message))).toEqual(['resend refused this email', 'batch-0', 'batch-1'])
})
