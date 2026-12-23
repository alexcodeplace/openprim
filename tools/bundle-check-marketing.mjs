import { rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

// @openprim/marketing — adapters load ONLY via subpath; core drags in neither, and the
// two adapters never pull each other. `api.brevo.com` marks the ESP wire. The self-managed mail composition
// is known by a sentence that only @openprim/mail has, since marketing names mail's errors without importing
// them, and by the modules in the bundle, which also shows an import of nothing but an error class.
const MAIL_ONLY_TEXT = 'html or text is required'
const mailModules = ({ modules }) => modules.filter((path) => /(?:^|\/)packages\/mail\//.test(path))
const carriesMail = (bundle) => bundle.text.includes(MAIL_ONLY_TEXT) || mailModules(bundle).length > 0

async function marketingBundle(label, code) {
  const f = `tmp-marketing-${label}-entry.mjs`
  writeFileSync(f, code)
  const r = await build({
    entryPoints: [f],
    bundle: true,
    write: false,
    format: 'esm',
    metafile: true,
    logLevel: 'silent',
  })
  rmSync(f)
  const [{ inputs }] = Object.values(r.metafile.outputs)
  return { text: r.outputFiles[0].text, modules: Object.keys(inputs).filter((path) => inputs[path].bytesInOutput > 0) }
}

const marketingCoreOut = await marketingBundle(
  'core',
  "import { validatePreSendLegalGate, getAdapter } from '@openprim/marketing'; globalThis.x = [validatePreSendLegalGate, getAdapter];",
)
if (marketingCoreOut.text.includes('api.brevo.com')) {
  console.error('TREE-SHAKE FAIL: marketing core bundle pulled the brevo ESP adapter wire')
  process.exit(1)
}
if (carriesMail(marketingCoreOut)) {
  console.error('TREE-SHAKE FAIL: marketing core bundle pulled the self-managed mail composition')
  process.exit(1)
}
console.log('TREE-SHAKE PASS: marketing core excludes both adapters (no brevo wire, no mail)')

const marketingSelfManagedOut = await marketingBundle(
  'self-managed',
  "import { makeSelfManagedAdapter } from '@openprim/marketing/self-managed'; globalThis.x = makeSelfManagedAdapter;",
)
// Both signs have to be here, or they prove nothing where they are missing.
if (!marketingSelfManagedOut.text.includes(MAIL_ONLY_TEXT) || mailModules(marketingSelfManagedOut).length === 0) {
  console.error('TREE-SHAKE FAIL: marketing self-managed bundle did NOT compose @openprim/mail')
  process.exit(1)
}
if (marketingSelfManagedOut.text.includes('api.brevo.com')) {
  console.error('TREE-SHAKE FAIL: marketing self-managed bundle dragged in the brevo ESP adapter')
  process.exit(1)
}
console.log(`TREE-SHAKE PASS: marketing self-managed composes mail (${mailModules(marketingSelfManagedOut).join(', ')}), excludes the brevo adapter`)

const marketingBrevoOut = await marketingBundle(
  'brevo',
  "import { makeBrevoAdapter } from '@openprim/marketing/brevo'; globalThis.x = makeBrevoAdapter;",
)
if (!marketingBrevoOut.text.includes('api.brevo.com')) {
  console.error('TREE-SHAKE FAIL: marketing brevo bundle is missing its own ESP wire')
  process.exit(1)
}
if (carriesMail(marketingBrevoOut)) {
  console.error(`TREE-SHAKE FAIL: marketing brevo bundle pulled @openprim/mail (it uses fetch): ${marketingBrevoOut.modules.join(', ')}`)
  process.exit(1)
}
console.log(`TREE-SHAKE PASS: marketing brevo carries the ESP wire (fetch), excludes mail: ${marketingBrevoOut.modules.join(', ')}`)
