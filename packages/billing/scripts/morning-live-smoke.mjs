import { readFile } from 'node:fs/promises'
import { morning, MORNING_SANDBOX_BASE_URL } from '../dist/morning.js'

const credentialsFile = process.env.MORNING_SANDBOX_CREDENTIALS_FILE
if (!credentialsFile) {
  console.log('Morning sandbox smoke skipped: MORNING_SANDBOX_CREDENTIALS_FILE is not set')
  process.exit(0)
}

const entries = Object.fromEntries(
  (await readFile(credentialsFile, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .map((line) => {
      const separator = line.indexOf('=')
      if (separator < 1) throw new Error('invalid credentials-file line')
      const key = line.slice(0, separator).trim()
      const value = line.slice(separator + 1).trim().replace(/^(['"])(.*)\1$/, '$2')
      return [key, value]
    }),
)

const apiUser = entries.MORNING_SANDBOX_API_KEY_ID
const apiPass = entries.MORNING_SANDBOX_API_SECRET
if (!apiUser || !apiPass) throw new Error('Morning sandbox credentials file is missing required keys')

const provider = morning({
  apiUser,
  apiPass,
  webhookSecret: 'live-smoke-not-used',
  baseUrl: MORNING_SANDBOX_BASE_URL,
})
const result = await provider.charge({
  chargeKey: `billing-live-smoke-${Date.now()}`,
  amount: 100n,
  currency: 'ILS',
  morning: {
    description: 'Billing adapter sandbox smoke',
    pluginId: 'openprim-billing-smoke',
    client: { name: 'Billing sandbox smoke', emails: [] },
    successUrl: 'https://example.com/morning-smoke/success',
    failureUrl: 'https://example.com/morning-smoke/failure',
    notifyUrl: 'https://example.com/morning-smoke/notify',
  },
})
if (result.kind !== 'requires_redirect' || !new URL(result.redirectUrl).protocol.startsWith('http')) {
  throw new Error('Morning sandbox did not return a redirect URL')
}
console.log('Morning sandbox smoke passed: 1 ILS payment page returned a redirect URL')
