import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/attachments.ts',
      'src/batch/postmark.ts',
      'src/batch/resend.ts',
      'src/schedule.ts',
      'src/resend.ts',
      'src/ses.ts',
      'src/postmark.ts',
      'src/brevo.ts',
      'src/sendgrid.ts',
      'src/capture.ts',
      'src/testing.ts',
    ],
    // The build copies the in-memory store and the RecordStore type out of @openprim/record-store, a dev dependency,
    // so installing mail does not install a database.
    neverBundle: ['resend', 'postmark', '@aws-sdk/client-sesv2'],
  }),
)
