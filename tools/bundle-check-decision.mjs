import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Decision composition must remain opt-in across the actual built package exports.
for (const [subpath, names] of [
  ['@openprim/ai', ['executeWithFallback', 'getAdapter']],
  ['@openprim/comments', ['post', 'getById', 'moderate']],
  ['@openprim/comments/moderation/decision', ['decisionModerator']],
]) {
  const isolated = await build({
    stdin: {
      contents: `import { ${names.join(', ')} } from '${subpath}'; globalThis.contract = [${names.join(', ')}];`,
      resolveDir: fileURLToPath(new URL('../packages/comments/', import.meta.url)),
      sourcefile: 'comments-decision-bundle-check.mjs',
    },
    bundle: true, write: false, format: 'esm', platform: 'node', metafile: true, logLevel: 'silent',
    external: ['drizzle-orm', 'drizzle-orm/*'],
  })
  const text = isolated.outputFiles[0].text
  const inputs = Object.keys(isolated.metafile.inputs).join('\n').replaceAll('\\', '/')
  const decision = subpath.endsWith('/decision')
  if (subpath.startsWith('@openprim/comments') && !decision && (inputs.includes('packages/ai/') || inputs.includes('@openprim/ai/'))) {
    throw new Error(`TREE-SHAKE FAIL: generic ${subpath} imports AI runtime`)
  }
  for (const token of ['makeSystemOneEvaluationAdapter', 'makeVercelEvaluationAdapter', 'GoogleGenAI', 'api.cloudflare.com', '/v1/systemone', 'Bearer ']) {
    if (text.includes(token)) throw new Error(`TREE-SHAKE FAIL: ${subpath} includes provider transport ${token}`)
  }
  console.log(`TREE-SHAKE PASS: ${subpath} excludes ${decision || subpath === '@openprim/ai' ? 'provider transport' : 'AI runtime'}`)
}
