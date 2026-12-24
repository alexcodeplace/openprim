const named = (error: unknown, name: string) => (error as { name?: unknown } | null | undefined)?.name === name

/** Something that a person typed can't be saved. `field` says what. */
export class WebhookInputError extends Error {
  get publicError() { return { code: 'WEBHOOK_INVALID', status: 422 } }
  override readonly name = 'WebhookInputError'
  constructor(readonly field: 'name' | 'url' | 'events' | 'before', message: string) { super(message) }
}

/** There are `maxWebhooks` already. */
export class WebhookLimitError extends Error {
  get publicError() { return { code: 'WEBHOOK_LIMIT', status: 409 } }
  override readonly name = 'WebhookLimitError'
  constructor(readonly max: number) { super(`there can be ${max} webhooks`) }
}

/** There is no such webhook, or it has no such delivery. */
export class WebhookNotFoundError extends Error {
  get publicError() { return { code: 'WEBHOOK_NOT_FOUND', status: 404 } }
  override readonly name = 'WebhookNotFoundError'
  constructor() { super('there is no such webhook or delivery') }
}

/** The actor acts for no customer or team, and `createWebhooks` does not say that the app has webhooks of its own. */
export class WebhookTenantError extends Error {
  get publicError() { return { code: 'WEBHOOK_TENANT_MISSING', status: 403 } }
  override readonly name = 'WebhookTenantError'
  constructor() { super('this actor has no tenantId. For the webhooks of the app itself, which belong to no customer, say appWebhooks: true in createWebhooks') }
}

/** Another delivery is on its way to the same webhook. Nothing was sent, and nothing has changed. */
export class WebhookBusyError extends Error {
  get publicError() { return { code: 'WEBHOOK_BUSY', status: 409 } }
  override readonly name = 'WebhookBusyError'
  constructor() { super('another delivery is on its way to this webhook') }
}

// They go by the name, so they work across copies of this package. Use them, and not instanceof.
export const isWebhookInputError = (error: unknown): error is WebhookInputError => named(error, 'WebhookInputError')
export const isWebhookLimitError = (error: unknown): error is WebhookLimitError => named(error, 'WebhookLimitError')
export const isWebhookNotFoundError = (error: unknown): error is WebhookNotFoundError => named(error, 'WebhookNotFoundError')
export const isWebhookTenantError = (error: unknown): error is WebhookTenantError => named(error, 'WebhookTenantError')
export const isWebhookBusyError = (error: unknown): error is WebhookBusyError => named(error, 'WebhookBusyError')
