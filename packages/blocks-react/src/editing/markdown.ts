/* Plain text from a chat, a README or a notes app is often Markdown. Only what such texts use every day is read. */

const BLOCK = /^(?:#{1,6} |[-*] |1[.)] |>(?: |$)|```|(?:---|\*\*\*)\s*$)/m
const INLINE = /\*\*\S[^*]*\*\*|\[[^[\]]+\]\([^\s()[]+\)|`[^`\n]+`/

export const isMarkdown = (text: string): boolean => BLOCK.test(text) || INLINE.test(text)

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function line(text: string): string {
  // Code first: signs in it mean nothing.
  return text.split(/(`[^`\n]+`)/).map((part, index) => (index % 2 === 1
    ? `<code>${escape(part.slice(1, -1))}</code>`
    : escape(part)
        .replace(/\[([^[\]]+)\]\(([^\s)[]+)\)/g, '<a href="$2">$1</a>')
        .replace(/\*\*(\S(?:[^*]*\S)?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[\s(])[*_](\S(?:[^*_]*\S)?)[*_](?=$|[\s).,;:!?])/g, '$1<em>$2</em>')
        .replace(/~~(\S(?:[^~]*\S)?)~~/g, '<s>$1</s>')
        .replaceAll('\n', '<br>'))).join('')
}

const ITEM = /^( *)([-*]|\d+[.)]) +(.*)$/

function list(rows: readonly string[]): string {
  const [, , mark = '-'] = ITEM.exec(rows[0]!)!
  const tag = /\d/.test(mark) ? 'ol' : 'ul'
  const items: { words: string; inner: string[] }[] = []
  for (const row of rows) {
    const [, indent = '', , words = ''] = ITEM.exec(row) ?? []
    if (indent.length >= 2 && items.length > 0) items.at(-1)!.inner.push(row.slice(2))
    else items.push({ words, inner: [] })
  }
  const start = tag === 'ol' && !/^1\D/.test(mark) ? ` start="${Number.parseInt(mark, 10)}"` : ''
  return `<${tag}${start}>${items.map(({ words, inner }) => `<li>${line(words)}${inner.length > 0 ? markdownToHtml(inner.join('\n')) : ''}</li>`).join('')}</${tag}>`
}

/** The words of a heading, without the signs that can stand behind them, too. */
function headingWords(row: string): string {
  let end = row.length
  while (row[end - 1] === '#') end -= 1
  return row.slice(0, end).trim()
}

/** How deep quotes can stand in each other. Every sign behind that belongs to the last one. */
const DEPTH = 20

export function markdownToHtml(text: string, depth = 0): string {
  // All that ends a line for a pattern has to end a row, or a row can be of no kind and never go.
  const rows = text.split(/\r\n?|[\n\u2028\u2029]/)
  const html: string[] = []
  /** The rows from here on that fit. */
  const take = (fits: (row: string) => boolean): string[] => {
    const end = rows.findIndex((row) => !fits(row))
    return rows.splice(0, end < 0 ? rows.length : end)
  }
  const kindOf = (row: string) => (ITEM.test(row) ? (/^ *\d/.test(row) ? 'ol' : 'ul') : BLOCK.test(row) ? 'block' : row.trim() ? 'words' : '')
  while (rows.length > 0) {
    const row = rows[0]!
    const heading = /^(#{1,6}) +(.*)$/.exec(row)
    if (!row.trim()) rows.shift()
    else if (heading) {
      html.push(`<h${heading[1]!.length}>${line(headingWords(heading[2]!))}</h${heading[1]!.length}>`)
      rows.shift()
    } else if (row.startsWith('```')) {
      rows.shift()
      html.push(`<pre><code>${escape(take((one) => !one.startsWith('```')).join('\n'))}</code></pre>`)
      rows.shift()
    } else if (/^(?:---|\*\*\*)\s*$/.test(row)) {
      html.push('<hr>')
      rows.shift()
    } else if (row.startsWith('>')) html.push(`<blockquote>${markdownToHtml(take((one) => one.startsWith('>')).map((one) => one.replace(depth < DEPTH ? /^> ?/ : /^(?:> ?)+/, '')).join('\n'), depth + 1)}</blockquote>`)
    else if (ITEM.test(row)) {
      const kind = kindOf(row)
      html.push(list(take((one) => ITEM.test(one) && (one.startsWith('  ') || kindOf(one) === kind))))
    } else html.push(`<p>${line(take((one) => kindOf(one) === 'words').join('\n'))}</p>`)
  }
  return html.join('')
}
