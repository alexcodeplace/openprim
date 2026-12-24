import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

/** Errors that `publicError` turns into a 500. All others say what a visitor may know, with `get publicError()` in the class. */
const INSIDE = [
  // A mistake in the code or settings of the app, not of the visitor.
  ['affiliate', ['InvalidSourceIdError', 'UnsupportedAccrualEntryTypeError', 'SecurityConfigurationError']],
  ['auth', ['InvalidApiKeyOwnerError', 'InvalidEngineConfigError', 'RefreshTransactionIsolationError']],
  ['billing', ['InvalidAmountError', 'InvalidRequestError', 'InvalidKeyComponentError', 'LedgerOutdatedError']],
  // Only inside the package: it undoes a transaction, and is caught there.
  ['commerce-checkout', ['CartTaken']],
  ['commerce-checkout', ['CheckoutSetupError']],
  ['commerce-reviews', ['ReviewsConfigError']],
  ['db', ['NeonServerlessConfigurationError', 'NodePgConfigurationError', 'SetBasedError']],
  ['entitlements', ['EntitlementTierError', 'EntitlementFeatureError', 'EntitlementExpiryError']],
  ['fields', ['FieldsLifecycleError', 'FieldsHeadlessError', 'FieldsImportError', 'FieldDefinitionVersionError']],
  ['i18n-translator', ['UnknownLocaleError', 'SourceUnavailableError', 'NoAdaptersConfiguredError']],
  ['i18n', ['I18nConfigError']],
  ['inventory', ['InventoryTransactionRequiredError']],
  ['ledger', ['LedgerIsolationError']],
  ['mail', ['MailValidationError']],
  ['marketing', ['ComplianceError', 'UnsupportedOperation']],
  ['metering', ['MeteringValidationError']],
  ['tax', ['TaxPricingError', 'InvalidVatRateError', 'InvalidVatDateError', 'NoRateForDateError', 'InvalidAmountError']],
  ['tenancy', ['ScopeViolationError']],
  ['uploads', ['PresignHeaderError']],
  ['util', ['BudgetExceededError', 'ConfigError', 'InvalidInstantError', 'InvalidTimeZoneError', 'CacheHeaderError', 'IdempotencyValidationError', 'PreloadError', 'RelativeUrlError', 'HtmlTemplateContextError']],
  // Something broke inside, such as a table, a stored value or the database.
  ['affiliate', ['PayoutLedgerMismatchError', 'PayoutFundingMigrationError', 'ReferralSettingsNotFoundError']],
  ['auth', ['ApiKeyLastUsedAtUpdateError', 'PasswordHasherError', 'EngineMismatchError']],
  ['billing', ['BillingMigrateError']],
  ['commerce-cart', ['CartMigrateError']],
  ['commerce-catalog', ['CatalogMigrateError']],
  ['commerce-checkout', ['CheckoutMigrateError']],
  ['commerce-fulfillment', ['FulfillmentMigrateError']],
  ['commerce-inventory', ['InventoryMigrateError']],
  ['commerce-marketplace', ['SplitIntegrityError', 'MarketplaceMigrateError']],
  ['commerce-orders', ['OrderIntegrityError', 'OrderMigrateError']],
  ['commerce-promotions', ['PromoMigrateError']],
  ['commerce-reviews', ['ReviewsMigrateError']],
  ['db', ['D1BatchError', 'TransactionCapabilityError']],
  ['fields', ['FieldDefinitionIntegrityError', 'FieldStoreError', 'FieldsStoreContractError']],
  ['inventory', ['InventoryMigrateError']],
  ['ledger', ['VestingInvariantError']],
  ['metering', ['MeteringStorageError', 'MeteringMigrateError']],
  // An answer of another service to us. Its status and text are about our key, not about the visitor.
  ['ai', ['EvaluationError', 'AIError', 'RateLimitError', 'TransientError', 'QuotaExhaustedError', 'AuthError', 'FatalError', 'GenerationControlError', 'GenerationResponseError', 'ModelListTruncatedError', 'AllModelsFailedError']],
  ['billing', ['PaypalSubscriptionError', 'PaypalApiError', 'PaypalPayloadError', 'SavingNotAllowedError', 'StripeChargeReadError']],
  ['db', ['NeonOperationError', 'NeonOwnedClientError', 'NeonCleanupError']],
  ['i18n', ['BundleLoadError']],
  ['invoicing', ['MorningDocumentReadError']],
  ['mail', ['MailProviderError']],
  ['marketing', ['MarketingProviderError']],
  ['util', ['OutboundFetchError']],
  // Only workers and webhooks meet these.
  ['billing', ['WebhookVerificationError']],
  ['commerce-checkout', ['FulfillmentIncompleteError']],
  ['jobs', ['TerminalJobError', 'JobLeaseError', 'JobWakeError']],
  ['marketing', ['CampaignStoppedError']],
  ['util', ['IdempotencyContentionError']],
  // Its own package catches it.
  ['commerce-checkout', ['CartTaken']],
  // OAuth has its own shape for errors, so the route has to write them.
  ['auth', ['InvalidOAuthClientNameError', 'InvalidOAuthRedirectUrisError', 'InvalidOAuthScopesError', 'OAuthClientNotFoundError', 'OAuthRedirectUriMismatchError', 'InvalidOAuthScopeError', 'UnsupportedCodeChallengeMethodError', 'InvalidOAuthCodeChallengeError', 'OAuthCodeNotFoundError', 'OAuthCodeAlreadyUsedError', 'OAuthCodeExpiredError', 'OAuthCodePrincipalMissingError', 'OAuthCodeClientMismatchError', 'InvalidOAuthCodeVerifierError', 'MissingOAuthClientSecretError', 'InvalidOAuthClientSecretError']],
  // Whoever is held back would learn why.
  ['affiliate', ['FraudHoldError', 'FraudContextError']],
  // It would tell strangers who has an account.
  ['auth', ['EmailTakenError']],
  // Caught in the file that throws it.
  ['commerce-checkout', ['CartTaken']],
  // Only a base. The classes on top of it say what happened.
  ['auth', ['AuthError', 'OtpError']],
  ['mail', ['MailError']],
  ['marketing', ['MarketingError']],
  ['tenancy', ['TenancyError']],
  ['i18n-translator', ['I18nTranslatorError']],
  // Not decided yet. These packages get their list on their own.
  ['i18n-content', ['I18nContentError', 'UnknownLocaleError', 'InvalidFieldKeyError', 'InvalidEntityIdError']],
  ['comments', ['CommentValidationError', 'CommentNotFoundError', 'CommentAuthzError', 'CommentSanitizationError', 'CommentModerationError', 'CommentModerationConflictError', 'InvalidCursorError']],
  ['content', ['ArchiveConflict', 'ContentAuthorizationError', 'ContentAuthzError', 'ContentExportError', 'ContentHeadlessError', 'ContentHierarchyError', 'ContentImportError', 'ContentLifecycleError', 'ContentMigrateError', 'ContentValidationError', 'ContentSanitizationError', 'ContentQueryError', 'ContentDefinitionError', 'ContentRouteError', 'SettingsValidationError', 'ContentStoreContractError', 'ContentNotFoundError', 'ContentConflictError', 'TermConflictError', 'TermCycleError', 'TermHasChildrenError', 'TermNotFoundError', 'TermValidationError']],
]

const PACKAGES = path.resolve(import.meta.dirname, '../packages')
const FOR_TESTS = /(?:\.test|test-fixture|test-support|test-helpers|harness)|\/(?:test|testing)[./]/

function* errorClasses() {
  for (const name of readdirSync(PACKAGES)) {
    // What a hook or component throws stays in the browser.
    if (name.endsWith('-react') || name.startsWith('ui-')) continue
    const source = path.join(PACKAGES, name, 'src')
    for (const file of readdirSync(source, { recursive: true })) {
      if (!/\.tsx?$/.test(file) || FOR_TESTS.test('/' + file)) continue
      const text = readFileSync(path.join(source, file), 'utf8')
      for (const { 0: start, 1: error, index } of text.matchAll(/^ *(?:export )?(?:abstract )?class (\w+) extends \w*Error\b/gm)) {
        // Up to its end, or to the next class when this one has no body.
        const [body] = text.slice(index + start.length).split(/\n\}|\n(?:export )?(?:abstract )?class /, 1)
        yield { name: `${name}: ${error}`, answers: body.includes('get publicError()') }
      }
    }
  }
}

test('every error says what a visitor may know, or is on the list of those that stay inside', () => {
  const inside = new Set(INSIDE.flatMap(([name, errors]) => errors.map((error) => `${name}: ${error}`)))
  const classes = [...errorClasses()]
  assert.deepEqual(classes.filter(({ name, answers }) => !answers && !inside.has(name)).map(({ name }) => name), [], 'decide what a visitor may know')
  assert.deepEqual(classes.filter(({ name, answers }) => answers && inside.has(name)).map(({ name }) => name), [], 'take it off the list')
  const known = new Set(classes.map(({ name }) => name))
  assert.deepEqual([...inside].filter((name) => !known.has(name)), [], 'gone, so take it off the list')
})
