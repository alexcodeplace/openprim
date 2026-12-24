import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

// The two email examples on openprim.net/compare, and the bytes each takes after `esbuild app.ts --bundle --minify
// --platform=node` and `gzip -9`. Whatever else @openprim/mail can do has an import path of its own, so an app that sends a
// plain email stays at that size. It was 3042 and 1507 before every email was checked for lost files, line breaks in headers, a
// second address in a name and headers or tags without a value, and before errors said how long to wait. It was 3338 and 1830
// before a request that can never be sent, such as one with a broken key, was an error of its own that nobody tries again.
const SLACK = 24
const PROVIDERS = {
  resend: { adapter: 'makeResendAdapter', key: 'RESEND_API_KEY', bytes: 3278, retryKey: '\n    idempotencyKey: `receipt-${order}`,' },
  sendgrid: { adapter: 'makeSendGridAdapter', key: 'SENDGRID_API_KEY', bytes: 1857, retryKey: '' },
}
const attachments = (name, others) => ({ imports: `import { ${name} } from '@openprim/mail/attachments'`, config: `, attachments: ${name}`, others })
const schedule = (name, key, others) => ({
  imports: `import { ${name} } from '@openprim/mail/schedule'`,
  code: `const later = ${name}({ apiKey: process.env.${key}! })
export const remind = (to: string, at: Date) => later.schedule({ from: 'orders@example.com', to, subject: 'Tomorrow at nine', text: 'See you then.' }, at)
export const forget = (cancelId: string) => later.cancel(cancelId)`,
  others,
})
/** What an app adds for each capability, and the names in its code that belong to other providers. */
const CAPABILITIES = {
  attachments: {
    resend: attachments('resendAttachments', ['RawContent', 'ContentID', 'disposition']),
    sendgrid: attachments('sendgridAttachments', ['RawContent', 'ContentID', 'content_type']),
  },
  schedule: {
    resend: schedule('makeResendScheduler', 'RESEND_API_KEY', ['scheduledAt', 'scheduled_sends']),
    sendgrid: schedule('makeSendGridScheduler', 'SENDGRID_API_KEY', ['scheduledAt', 'scheduled_at']),
  },
  batch: {
    resend: {
      imports: "import { makeResendBatch, type ResendBatchMessage } from '@openprim/mail/batch/resend'",
      code: 'const batch = makeResendBatch({ apiKey: process.env.RESEND_API_KEY! })\nexport const sendAll = (messages: ResendBatchMessage[]) => batch.send(messages)',
      others: ['TextBody', 'sendEmailBatch'],
    },
  },
}
/** Files in dist that a plain email must not include: the capabilities and the code they share. */
const EXTRA = /mail\/dist\/(?:attachments|schedule|batch|request)/

const example = (provider, { adapter, key, retryKey }, { imports = '', config = '', code = '' } = {}) => `import { createMail } from '@openprim/mail'
import { ${adapter} } from '@openprim/mail/${provider}'
${imports}
const ${provider} = ${adapter}({ apiKey: process.env.${key}!${config} })
const mail = createMail(${provider})

export async function sendReceipt(to: string, order: string) {
  const { id } = await mail.send({
    from: 'Lamp Shop <orders@example.com>',
    to,
    subject: \`Your order \${order}\`,
    html: \`<p>Thanks! We're packing order \${order}.</p>\`,${retryKey}
  })
  return id
}
${code}
`

async function bundle(contents) {
  const { outputFiles: [file], metafile } = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, minify: true, platform: 'node', write: false, metafile: true, logLevel: 'silent',
  })
  const [{ inputs }] = Object.values(metafile.outputs)
  return {
    code: file.text,
    bytes: gzipSync(file.contents, { level: 9 }).byteLength,
    modules: Object.keys(inputs).filter((path) => inputs[path].bytesInOutput > 0),
  }
}

let tooLarge = false
for (const [provider, setup] of Object.entries(PROVIDERS)) {
  const plain = await bundle(example(provider, setup))
  const extra = plain.modules.filter((path) => EXTRA.test(path))
  if (extra.length > 0) throw new Error(`MAIL SIZE FAIL: a plain email through ${provider} includes ${extra.join(', ')}`)
  const added = []
  for (const [name, { [provider]: use }] of Object.entries(CAPABILITIES)) {
    if (!use) continue
    const { code, bytes } = await bundle(example(provider, setup, use))
    const foreign = use.others.find((word) => code.includes(word))
    if (foreign) throw new Error(`MAIL SIZE FAIL: ${name} for ${provider} includes ${foreign}, which belongs to another provider`)
    added.push(`${name} +${bytes - plain.bytes}`)
  }
  const fits = plain.bytes <= setup.bytes + SLACK
  tooLarge ||= !fits
  console.log(`MAIL SIZE ${fits ? 'PASS' : 'FAIL'}: a plain email through ${provider} takes ${plain.bytes} bytes${fits ? '' : `, up from ${setup.bytes}`}; ${added.join(', ')}`)
}
if (tooLarge) throw new Error('MAIL SIZE FAIL: a plain email has grown. Give new code an import path of its own.')
