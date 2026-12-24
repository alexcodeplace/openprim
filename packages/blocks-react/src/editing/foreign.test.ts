// @vitest-environment jsdom
import { writeBlocks } from '@openprim/blocks'
import { expect, it, vi } from 'vitest'
import { BlockDocument } from '../document/block-document'
import { saved, testBlocks } from '../test-blocks'
import { copiedHtml } from './clipboard'
import { readForeign, readWords, trimmedLine } from './foreign'

const texts = new BlockDocument(testBlocks())
const read = (html: string) => {
  const found = readForeign(html, texts, () => true)
  return 'line' in found ? found.line : found.blocks.map((block) => writeBlocks([block]))
}

it.each([
  ['a part of a line', 'One <i>two</i> <span style="font-weight:700">three</span>', 'One <em>two</em> <strong>three</strong>'],
  ['a text in a wrapper that is not bold', '<b id="docs-internal-guid-1"><p>One</p><p><br></p><p>Two</p></b>', [saved.paragraph('One'), saved.paragraph('Two')]],
  ['what runs and what leads nowhere good', '<p onclick="x()">a<script>x()</script><a href="javascript:x()">b</a><a href="/c" target="_blank">c</a></p>', [saved.paragraph('ab<a href="/c" target="_blank" rel="noopener">c</a>')]],
  ['a title that would send every address of the page elsewhere', '<h2>x<base href="https://example.com/"></h2>', [saved.heading('x')]],
  ['boxes in boxes', '<section><div><h2>A</h2>loose <b>words</b><p>B</p></div></section>', [saved.heading('A'), saved.paragraph('loose <strong>words</strong>'), saved.paragraph('B')]],
])('reads %s', (_, html, expected) => {
  expect(read(html)).toEqual(expected)
})

it('gives a list of a word processor to the blocks as a list', () => {
  const blocks = testBlocks()
  let seen = ''
  const list = blocks.findIndex(({ type }) => type.name === 'core/list')
  // Nothing takes the outer list here, so the one in its item is offered next. The first one counts.
  blocks[list] = { ...blocks[list]!, fromElement: (element) => { if (element.localName === 'ul') seen ||= element.outerHTML; return null } }
  readForeign(
    '<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·</span>One</p><p style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">o</span>Two</p>',
    new BlockDocument(blocks),
    () => true,
  )
  expect(seen).toBe('<ul><li>One<ul><li>Two</li></ul></li></ul>')
})

it('never takes a part out of the inert document', () => {
  const make = vi.spyOn(document, 'createElement')
  read('<p style="mso-list:l0 level1 lfo1"><b>One</b><img src="x.png" onerror="x()"></p><p><span style="font-weight:700"><i>Two</i></span></p>')
  const made = make.mock.calls.map(([name]) => name)
  make.mockRestore()
  expect(made).toEqual(['template'])
})

it.each([
  ['a number in front of a list', () => read(`<p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">${'1'.repeat(200_000)}a1a.</span>One</p>`)],
  ['line breaks', () => trimmedLine(`${'<br>'.repeat(200_000)}x`)],
  ['beginnings of what was copied', () => copiedHtml({ getData: () => '<!--StartFragment-->'.repeat(100_000) } as unknown as DataTransfer)],
])('does not hang on many %s', (_, run) => {
  const start = performance.now()
  run()
  expect(performance.now() - start).toBeLessThan(2000)
})

it('keeps words as words', () => {
  expect(readWords('a <b>\nc', texts)).toEqual({ line: 'a &lt;b&gt;<br>c' })
})
