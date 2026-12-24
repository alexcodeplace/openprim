export function assertGoogleSdkFreeBundle(output, metafile) {
  if (!output.includes('function google(')) throw new Error('ai/google bundle missing adapter')
  for (const token of ['@google/genai', 'GoogleGenAI', 'function openaiCompat(', 'function anthropic(', 'function createMock(']) {
    if (output.includes(token)) throw new Error('ai/google bundle acquired forbidden dependency: ' + token)
  }
  const paths = [...Object.keys(metafile?.inputs ?? {}), ...Object.values(metafile?.outputs ?? {}).flatMap(file => (file.imports ?? []).map(item => item.path))]
  if (paths.some(path => /(?:@google[\/\\]genai|@google[+]genai)/.test(path))) throw new Error('ai/google bundle contains SDK input or import')
  if (Buffer.byteLength(output, 'utf8') > 32 * 1024) throw new Error('ai/google bundle exceeds native transport size budget')
}
