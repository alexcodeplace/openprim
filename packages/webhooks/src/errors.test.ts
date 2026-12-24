import { expect, it } from 'vitest'
import {
  WebhookBusyError, WebhookInputError, WebhookLimitError, WebhookNotFoundError, isWebhookBusyError, isWebhookInputError, isWebhookLimitError, isWebhookNotFoundError,
} from './index.js'

it('gives every error a code, a status and a check that works across copies of the package', () => {
  const cases = [
    [new WebhookInputError('url', 'no'), isWebhookInputError, { code: 'WEBHOOK_INVALID', status: 422 }],
    [new WebhookLimitError(20), isWebhookLimitError, { code: 'WEBHOOK_LIMIT', status: 409 }],
    [new WebhookNotFoundError(), isWebhookNotFoundError, { code: 'WEBHOOK_NOT_FOUND', status: 404 }],
    [new WebhookBusyError(), isWebhookBusyError, { code: 'WEBHOOK_BUSY', status: 409 }],
  ] as const
  for (const [error, isOne, publicError] of cases) {
    expect(error.publicError).toEqual(publicError)
    expect(cases.filter(([, check]) => check({ name: error.name })).map(([, check]) => check)).toEqual([isOne])
    for (const other of [new Error('no'), null, undefined, error.name]) expect(isOne(other)).toBe(false)
  }
})
