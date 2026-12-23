import { Miniflare } from 'miniflare'

export async function startD1(statements = []) {
  const worker = new Miniflare({
    cf: false,
    modules: true,
    script: 'export default { fetch() { return new Response(null) } }',
    d1Databases: ['DB'],
  })
  try {
    const binding = await worker.getD1Database('DB')
    if (statements.length > 0) await binding.batch(statements.map((statement) => binding.prepare(statement)))
    return { binding, stop: () => worker.dispose() }
  } catch (error) {
    await worker.dispose()
    throw error
  }
}
