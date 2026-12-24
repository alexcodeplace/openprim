import test from 'node:test'
import assert from 'node:assert/strict'
import { assertGoogleSdkFreeBundle } from '../tools/ai-google-bundle-contract.mjs'

test('native Google transport bundle is accepted without an external SDK import', () => {
  assert.doesNotThrow(() => assertGoogleSdkFreeBundle('function google() { return fetch; }', { inputs: { 'packages/ai/dist/google.js': {} }, outputs: {} }))
})
test('Google SDK references and alternate adapters cannot pass the bundle gate', () => {
  for (const token of ['@google/genai', 'GoogleGenAI', 'function openaiCompat(', 'function anthropic(', 'function createMock(']) assert.throws(() => assertGoogleSdkFreeBundle('function google() ' + token, {}), /forbidden/)
})
test('metafile catches SDK code even when bundle symbols are renamed', () => {
  assert.throws(() => assertGoogleSdkFreeBundle('function google()', { inputs: { 'node_modules/.pnpm/@google+genai@2.18.0/index.js': {} } }), /SDK/)
  assert.throws(() => assertGoogleSdkFreeBundle('function google()', { outputs: { 'out.js': { imports: [{ path: '@google/genai' }] } } }), /SDK/)
})
test('missing adapter and unexpectedly large runtime fail closed', () => {
  assert.throws(() => assertGoogleSdkFreeBundle('unrelated', {}), /missing/)
  assert.throws(() => assertGoogleSdkFreeBundle('function google()' + 'x'.repeat(32768), {}), /budget/)
})
