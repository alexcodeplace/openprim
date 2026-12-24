import { fromBase64 } from '@openprim/util/crypto'
import { expect, it } from 'vitest'
import { signedHeaders, webhookSecret } from './signature.js'

it('signs as Standard Webhooks says', async () => {
  // The public example of its specification, in two parts, because scanners take it for a real secret.
  const secret = 'whsec_' + 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
  expect(await signedHeaders(secret, 'msg_p5jXN8AQM9LWM0D4loKWxJek', new Date(1_614_265_330_000), '{"test": 2432232314}')).toEqual({ // gitleaks:allow
    'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
    'webhook-timestamp': '1614265330',
    'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
  })
})

it('makes another secret for every app, webhook and version, and the same one again', async () => {
  const make = (app: string, id: string, version: number) => webhookSecret(app.repeat(32), id, version)
  const secrets = await Promise.all([make('a', 'one', 1), make('b', 'one', 1), make('a', 'two', 1), make('a', 'one', 2)])
  expect(new Set(secrets).size).toBe(4)
  expect(await make('a', 'one', 1)).toBe(secrets[0])
  for (const secret of secrets) {
    expect(secret).toMatch(/^whsec_/)
    expect(fromBase64(secret.slice('whsec_'.length))).toHaveLength(32)
  }
})
