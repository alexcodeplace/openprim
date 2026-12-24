import { describe, expect, it, vi } from 'vitest'
import { element, openTag, tokenize } from './html/index.js'
import { cleanBlocks, renderBlocks } from './index.js'

/** Does what the usual cleaners do: takes out scripts and handlers, and ends what is open. */
function clean(html: string): string {
  const open: string[] = []
  let cleaned = ''
  for (const token of tokenize(html)) {
    if (token.kind === 'text') cleaned += token.source.replaceAll('<', '&lt;')
    else if (token.kind === 'open' && token.name !== 'script' && token.name !== 'style') {
      cleaned += openTag(token.name, Object.fromEntries(Object.entries(token.attributes).filter(([name]) => !name.startsWith('on'))))
      if (!element(token.name).endsWith('/>')) open.push(token.name)
    } else if (token.kind === 'close' && open.includes(token.name)) {
      let name: string | undefined
      do {
        name = open.pop()
        cleaned += `</${name}>`
      } while (name !== token.name)
    }
  }
  return cleaned + open.reverse().map((name) => `</${name}>`).join('')
}

const child = '<!-- wp:paragraph -->\n<p>One</p>\n<!-- /wp:paragraph -->'
const group = (before: string, after: string, inner = child) => `<!-- wp:group {"a":"<b>"} -->\n${before}${inner}${after}\n<!-- /wp:group -->`

describe('cleanBlocks', () => {
  it('changes nothing in a clean text', () => {
    const content = `${group('<div class="wp-block-group"><div>', '</div></div>', `${child}\n\n${child}`)}\n\n<p>loose</p>\n<!-- wp:more /-->`
    expect(cleanBlocks(content, clean)).toBe(content)
  })

  it('cleans every block and what stands between them', () => {
    const bad = '<img src="x" onerror="alert(1)">'
    const good = '<img src="x"/>'
    const content = (image: string) => `${image}${group(`<div>${image}`, '</div>', `<!-- wp:x -->${image}<!-- /wp:x -->`)}${image}`
    expect(cleanBlocks(content(bad), clean)).toBe(content(good))
  })

  it('never shows a marker to the function', () => {
    const spy = vi.fn((html: string) => html)
    cleanBlocks(`<div>${group('<div>', '</div>')}</div>`, spy)
    expect(spy).toHaveBeenCalled()
    for (const [html] of spy.mock.calls) expect(html).not.toContain('<!--')
  })

  it('takes out the blocks in an element that the function takes out', () => {
    const withoutForms = (html: string) => html.replace(/<form>.*?<\/form>/s, '')
    expect(cleanBlocks(group('<div><form>', '</form></div>'), withoutForms)).toBe(group('<div>', '</div>', ''))
  })

  it.each([
    ['an attribute', '<a title="', '">x</a>'],
    ['a style', '<style>', '</style>'],
    ['a text field', '<textarea>', '</textarea>'],
    ['a drawing', '<svg><style>', '</style></svg>'],
    ['a style in a formula', '<math><mtext><style></math>', '</style></mtext></math>'],
    ['an attribute in a formula', '<math><mtext><mglyph><style><a title="</style></mglyph></mtext></math>', '"></a></style></mglyph></mtext></math>'],
    ['a text of a drawing', '<svg><![CDATA[></svg>', ']]></svg>'],
    ['a style that ends a drawing', '<svg><p><style></svg>', '</style></p>'],
    ['a list of choices', '<select>', '</select>'],
    ['a comment', '<!-- ', ' -->'],
    ['the name of a tag', '<scr', 'ipt>alert(1)</script>'],
  ])('puts no child into %s', (_, before, after) => {
    const inner = '<!-- wp:x -->" onmouseover="alert(1)<!-- /wp:x -->'
    // This function lets everything through, so only the place decides.
    const content = cleanBlocks(group(before, after, inner), (html) => html)
    expect(content).not.toContain('onmouseover')
    expect(content).not.toMatch(/<script/i)
  })

  // Many cleaners write "<" and ">" in an attribute as they are.
  it.each([
    ['a whole block', '<a title="&lt;!-- wp:group --&gt;&lt;b onmouseover=alert(1) &gt;">', '<a title="&lt;!-- wp:group --><b onmouseover=alert(1) >">'],
    ['the beginning of a marker', "<a title='&lt;!-- wp:x {'>", "<a title='&lt;!-- wp:x {'>"],
  ])('makes no marker of %s in an attribute', async (_, before, after) => {
    const inner = '<!-- wp:x {"a":1} -->1<!-- /wp:x -->'
    const cleaned = cleanBlocks(group(before, '</a>', inner), (html) => html.replaceAll('&lt;', '<').replaceAll('&gt;', '>'))
    expect(cleaned).toBe(group(after, '</a>', inner))
    expect(await renderBlocks(cleaned)).not.toContain('<b class')
  })

  it('makes no marker of a comment in which a child stood', () => {
    const content = group('<!-- wp:x {"a":"', '"} -->', '<!-- wp:y /-->')
    expect(cleanBlocks(content, (html) => html)).toBe(group('<!---->', '', ''))
  })

  it.each(['a ', '<svg>a '])('makes no tag of the text of two blocks after %s', async (before) => {
    const block = (text: string) => `<!-- wp:x -->${text}<!-- /wp:x -->`
    const cleaned = cleanBlocks(block(`${before}<`) + block('img src=x onerror=alert(1)>'), (html) => html)
    expect(await renderBlocks(cleaned)).toBe(`${before}&lt;img src=x onerror=alert(1)>`)
  })

  it('is not fooled by the word that stands for a child', () => {
    const inner = '<!-- wp:x -->CHILD<!-- /wp:x -->'
    const decode = (html: string) => html.replaceAll('&#98;', 'b')
    const content = cleanBlocks(group('<p>&#98;lockplace0x0z</p><p>', '</p>', inner), decode)
    expect(content.split('CHILD')).toHaveLength(2)
    expect(cleanBlocks(group('<p>blockplace0x0z', '</p>', inner), (html) => html)).toBe(group('<p>blockplace0x0z', '</p>', inner))
  })

  it('keeps markup that goes around several blocks', () => {
    const content = `<div class="page">${child}\n\n${child}</div>`
    expect(cleanBlocks(content, clean)).toBe(content)
  })

  it('does not lose the blocks after loose markup that is broken', () => {
    expect(cleanBlocks(`<a title="${child}">x`, clean)).toContain(child)
    expect(cleanBlocks(`<!-- note ${child}`, clean)).toBe(child)
  })

  it('cleans many blocks inside each other', () => {
    const many = 20_000
    const content = '<!-- wp:group --><div>'.repeat(many) + '</div><!-- /wp:group -->'.repeat(many)
    expect(cleanBlocks(content, clean) === content).toBe(true)
  })
})
