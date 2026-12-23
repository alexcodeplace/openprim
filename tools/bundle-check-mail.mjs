import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

// The two email examples on openprim.net/compare, and the bytes each took before @openprim/mail could do more than send:
// `esbuild app.ts --bundle --minify --platform=node` and `gzip -9`, on 23 December 2026. Everything else has an import path
// of its own, so an app that sends a plain email stays at that size. Three things may add to it: the few bytes that hook a
// capability in, the refusal of files by an adapter that can't send them, so that an email never goes out without its files, and
// the check that nothing in a message becomes a header or a recipient of its own.
const HOOK = 24
const REFUSAL = 60
const ONE_ADDRESS = 150
const PROVIDERS = {
  resend: { adapter: 'makeResendAdapter', key: 'RESEND_API_KEY', bytes: 3042, retryKey: '\n    idempotencyKey: `receipt-${order}`,' },
  sendgrid: { adapter: 'makeSendGridAdapter', key: 'SENDGRID_API_KEY', bytes: 1507, retryKey: '' },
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

for (const [provider, setup] of Object.entries(PROVIDERS)) {
  const plain = await bundle(example(provider, setup))
  const extra = plain.modules.filter((path) => Object.keys(CAPABILITIES).some((name) => path.includes(`mail/dist/${name}`)))
  if (extra.length > 0) throw new Error(`MAIL SIZE FAIL: a plain email through ${provider} includes ${extra.join(', ')}`)
  if (plain.bytes > setup.bytes + HOOK + REFUSAL + ONE_ADDRESS) {
    throw new Error(`MAIL SIZE FAIL: a plain email through ${provider} takes ${plain.bytes} bytes, up from ${setup.bytes}. Give new code an import path of its own.`)
  }
  const added = []
  for (const [name, { others }] of Object.entries(CAPABILITIES)) {
    const { code, bytes } = await bundle(example(provider, setup, name))
    const foreign = others[provider].find((word) => code.includes(word))
    if (foreign) throw new Error(`MAIL SIZE FAIL: ${name} for ${provider} includes ${foreign}, which belongs to another provider`)
    added.push(`${name} +${bytes - plain.bytes}`)
  }
  console.log(`MAIL SIZE PASS: a plain email through ${provider} takes ${plain.bytes} bytes; ${added.join(', ')}`)
}
