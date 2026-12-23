import { createHash } from 'node:crypto'
import { cloudflareTest } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'

/** Answers a request with one file: its length and SHA-256 as the message ID, or a refusal when the name isn't the one sent. */
function receipt(file: { filename?: string; name?: string; content: string } | undefined): string {
  if ((file?.filename ?? file?.name) !== 'חשבונית.pdf') return 'wrong-name'
  const bytes = Buffer.from(file!.content, 'base64')
  return bytes.length + '-' + createHash('sha256').update(bytes).digest('hex')
}

// A fake Resend, Brevo and SendGrid for the workerd tests (src/**/*.cf.test.ts): every fetch the Worker makes lands here, after workerd has
// validated its init. The made-up key in the Authorization header picks the answer.
async function outbound(request: Request): Promise<Response> {
  const url = new URL(request.url)
  // A followed redirect would land here and answer a valid acknowledgment, so following it would pass for success.
  if (url.hostname === 'redirect-target.test') return Response.json({ id: 'followed-redirect' })
  // Scheduling, cancelling and batches.
  if (url.href === 'https://api.resend.com/emails/workerd-message/cancel') return Response.json({ object: 'email', id: 'workerd-message' })
  if (url.href === 'https://api.resend.com/emails/batch') {
    const emails = await request.json() as unknown[]
    return Response.json({ data: emails.slice(1).map((_, index) => ({ id: 'batch-' + index })), errors: [{ index: 0, message: 'refused' }] })
  }
  if (url.href === 'https://api.sendgrid.com/v3/mail/batch') return Response.json({ batch_id: 'WorkerdBatch' }, { status: 201 })
  if (url.href === 'https://api.sendgrid.com/v3/user/scheduled_sends') return Response.json(await request.json(), { status: 201 })
  if (request.method === 'DELETE' && url.href.startsWith('https://api.brevo.com/v3/smtp/email/')) return new Response(null, { status: 204 })
  if (url.href === 'https://api.brevo.com/v3/smtp/email') {
    return Response.json({ messageId: receipt((await request.json() as { attachment?: never[] }).attachment?.[0]) }, { status: 201 })
  }
  if (url.href === 'https://api.sendgrid.com/v3/mail/send') {
    const id = receipt((await request.json() as { attachments?: never[] }).attachments?.[0])
    return new Response(null, { status: 202, headers: { 'x-message-id': id } })
  }
  if (url.href !== 'https://api.resend.com/emails' || request.method !== 'POST') return new Response('unexpected', { status: 599 })
  const auth = request.headers.get('authorization')
  if (auth === 'Bearer re_workerd_redirect') return new Response(null, { status: 307, headers: { location: 'https://redirect-target.test/emails' } })
  if (auth === 'Bearer re_workerd_files') {
    return Response.json({ id: receipt((await request.json() as { attachments?: never[] }).attachments?.[0]) })
  }
  if (auth !== 'Bearer re_workerd_ok') return Response.json({ name: 'validation_error' }, { status: 401 })
  const body = await request.json() as { to?: unknown }
  return Response.json({ id: Array.isArray(body.to) && body.to.length === 1 ? 'workerd-message' : 'unexpected-body' })
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2026-08-19',
        compatibilityFlags: ['nodejs_compat'],
        outboundService: outbound,
      },
    }),
  ],
  test: {
    include: ['src/**/*.cf.test.ts'],
  },
})
