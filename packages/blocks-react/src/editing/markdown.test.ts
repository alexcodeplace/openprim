import { expect, it } from 'vitest'
import { isMarkdown, markdownToHtml } from './markdown'

it('reads what everyday texts use', () => {
  const text = ['# Title', '', 'Some **bold** and *slanted* [link](https://example.com/a)', 'second row', '', '- a', '  - inner', '- b', '3. c', '', '> said', '', '```js', 'a < b && **c**', '```', '---'].join('\n')
  expect(markdownToHtml(text)).toBe([
    '<h1>Title</h1>',
    '<p>Some <strong>bold</strong> and <em>slanted</em> <a href="https://example.com/a">link</a><br>second row</p>',
    '<ul><li>a<ul><li>inner</li></ul></li><li>b</li></ul>',
    '<ol start="3"><li>c</li></ol>',
    '<blockquote><p>said</p></blockquote>',
    '<pre><code>a &lt; b &amp;&amp; **c**</code></pre>',
    '<hr>',
  ].join(''))
})

it.each(['Just words, 2 * 3 * 4', 'a - b\nc_d_e', '#hashtag', 'In 2024. we'])('leaves other text alone: %s', (text) => {
  expect(isMarkdown(text)).toBe(false)
})

it('knows every sign that ends a line', () => {
  expect(markdownToHtml('- a\u2028# b\u2029c')).toBe('<ul><li>a</li></ul><h1>b</h1><p>c</p>')
})

it('ends with a line that starts like something else', () => {
  expect(markdownToHtml('**a**\n>')).toBe('<p><strong>a</strong></p><blockquote></blockquote>')
})

it.each([
  ['brackets', '['.repeat(200_000)],
  ['links without an end', '[a](x'.repeat(100_000)],
  ['signs of a heading', `# ${'#'.repeat(200_000)}x`],
  ['quotes in quotes', '> '.repeat(100_000)],
])('does not hang on many %s', (_, text) => {
  const start = performance.now()
  isMarkdown(text)
  markdownToHtml(text)
  expect(performance.now() - start).toBeLessThan(2000)
})

it('reads the signs behind a heading, and an address up to its end', () => {
  expect(markdownToHtml('## A #1 ##\n[a](/b)c)')).toBe('<h2>A #1</h2><p><a href="/b">a</a>c)</p>')
})
