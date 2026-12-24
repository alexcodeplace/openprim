import { EvaluationError } from '@openprim/ai/evaluation'
import { EmailTakenError, InvalidSessionError, RoleDeniedError, SessionCheckError, WrongOriginError } from '@openprim/auth'
import { ChargeIntentPendingError, InvalidRequestError } from '@openprim/billing'
import { PayoutError } from '@openprim/billing/payouts'
import { OrderIntegrityError, OrderValidationError } from '@openprim/commerce-orders'
import { OrderFinanceError } from '@openprim/commerce-orders/finance'
import { AccountError } from '@openprim/ledger/accounts'
import { PermissionDeniedError } from '@openprim/util/actor'
import { errorResponse, publicError } from '@openprim/util/errors'
import { describe, expect, it } from 'vitest'

describe('errors of our packages, as an app installs them', () => {
  it.each([
    [new InvalidSessionError('invalid credentials', 'bad_credentials'), 'INVALID_CREDENTIALS', 401],
    [new InvalidSessionError('no session', 'missing_principal'), 'INVALID_SESSION', 401],
    [new SessionCheckError({ cause: new Error('connect ECONNREFUSED') }), 'AUTH_SESSION_CHECK_FAILED', 503],
    [new RoleDeniedError('admin'), 'ROLE_DENIED', 403],
    [new WrongOriginError(), 'WRONG_ORIGIN', 403],
    [new PermissionDeniedError('orders.refund'), 'PERMISSION_DENIED', 403],
    [new ChargeIntentPendingError('order-1'), 'CHARGE_INTENT_PENDING', 409],
    [new OrderFinanceError('ORDER_FINANCE_NOT_FOUND'), 'ORDER_FINANCE_NOT_FOUND', 404],
    [new AccountError('ACCOUNT_FROZEN'), 'ACCOUNT_FROZEN', 403],
  ])('%s', (error, code, status) => {
    expect(publicError(error)).toEqual({ code, status, fields: [] })
  })

  it.each([
    // The AI provider refused our key. That's not the visitor's login.
    new EvaluationError('auth', { httpStatus: 401 }),
    new InvalidRequestError('No charge was saved under order-1', { field: 'chargeKey' }),
    new OrderFinanceError('ORDER_FINANCE_INTEGRITY'),
    new AccountError('ACCOUNT_INVARIANT'),
    new OrderIntegrityError('total'),
    // It would tell strangers who has an account.
    new EmailTakenError(),
    // A setting of the shop.
    new PayoutError('PAYOUT_AUTOMATION_DISABLED'),
  ])('%s stays inside', (error) => {
    expect(publicError(error)).toBeNull()
  })

  it('answers in one shape', async () => {
    const response = errorResponse(new OrderValidationError('email'), {
      ORDER_VALIDATION: 'Please check the form.', 'ORDER_VALIDATION.email': 'Please enter your email.', INTERNAL: 'Please try again.',
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: {
      code: 'ORDER_VALIDATION', message: 'Please check the form.', fields: [{ field: 'email', code: 'ORDER_VALIDATION', message: 'Please enter your email.' }],
    } })
  })
})
