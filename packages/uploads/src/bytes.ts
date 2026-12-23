/** The first `length` bytes of a stream, and whether there were more. The rest is not read. */
export async function takeBytes(stream: ReadableStream<Uint8Array>, length: number): Promise<{ bytes: Uint8Array; more: boolean }> {
  const reader = stream.getReader()
  const stop = () => void reader.cancel().catch(() => undefined)
  const chunks: Uint8Array[] = []
  let size = 0
  while (size <= length) {
    const { done, value } = await reader.read()
    if (done) break
    if (!(value instanceof Uint8Array)) {
      stop()
      throw new TypeError('The stream has to give bytes, as Uint8Array')
    }
    chunks.push(value)
    size += value.length
  }
  if (size > length) stop()
  const bytes = new Uint8Array(Math.min(size, length))
  let at = 0
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - at)
    bytes.set(part, at)
    at += part.length
  }
  return { bytes, more: size > length }
}
