import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

// The two email examples on openprim.net/compare, and the bytes each takes after `esbuild app.ts --bundle --minify
// --platform=node` and `gzip -9`. Whatever else @openprim/mail can do has an import path of its own, so an app that sends a
// plain email stays at that size. It was 3042 and 1507 before every email was checked for lost files, line breaks in headers, a
// second address in a name and headers or tags without a value.
const SLACK = 24
const PROVIDERS = {
  resend: { adapter: 'makeResendAdapter', key: 'RESEND_API_KEY', bytes: 3249, retryKey: '\n    idempotencyKey: `receipt-${order}`,' },
  sendgrid: { adapter: 'makeSendGridAdapter', key: 'SENDGRID_API_KEY', bytes: 1699, retryKey: '' },
}
/** What turns each capability on, and the names in its code that belong to other providers. */
const CAPABILITIES = {
  attachments: { others: { resend: ['RawContent', 'ContentID', 'disposition'], sendgrid: ['RawContent', 'ContentID', 'content_type'] } },
}

const example = (provider, { adapter, key, retryKey }, capability) => `import { createMail } from '@openprim/mail'
import { ${adapter} } from '@openprim/mail/${provider}'
${capability ? `import { ${provider}Attachments } from '@openprim/mail/attachments'` : ''}
const ${provider} = ${adapter}({ apiKey: process.env.${key}!${capability ? `, attachments: ${provider}Attachments` : ''} })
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
  const extra = plain.modules.filter((path) => Object.keys(CAPABILITIES).some((name) => path.includes(`mail/dist/${name}`)))
  if (extra.length > 0) throw new Error(`MAIL SIZE FAIL: a plain email through ${provider} includes ${extra.join(', ')}`)
  const added = []
  for (const [name, { others }] of Object.entries(CAPABILITIES)) {
    const { code, bytes } = await bundle(example(provider, setup, name))
    const foreign = others[provider].find((word) => code.includes(word))
    if (foreign) throw new Error(`MAIL SIZE FAIL: ${name} for ${provider} includes ${foreign}, which belongs to another provider`)
    added.push(`${name} +${bytes - plain.bytes}`)
  }
  const fits = plain.bytes <= setup.bytes + SLACK
  tooLarge ||= !fits
  console.log(`MAIL SIZE ${fits ? 'PASS' : 'FAIL'}: a plain email through ${provider} takes ${plain.bytes} bytes${fits ? '' : `, up from ${setup.bytes}`}; ${added.join(', ')}`)
}
if (tooLarge) throw new Error('MAIL SIZE FAIL: a plain email has grown. Give new code an import path of its own.')
