import { describe, expect, it } from 'vitest'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Attributes, type Block, type BlockContent } from '../index.js'
import { textTypes } from './index.js'

const typeOf = (name: string | null) => textTypes.find((type) => type.name === name)!
const only = (content: string): Block => readBlocks(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const li = (text: string, nested = '') => wrap('list-item', '', `<li>${text}${nested}</li>`)
const ul = (...items: string[]) => wrap('list', '', `<ul class="wp-block-list">${items.join('\n\n')}</ul>`)

/** Writes the block and everything in it from what was read, as if somebody had made it here. */
function again(block: Block): Block {
  const type = typeOf(block.name)
  const content = openBlock(type, block)
  if (!content) throw new Error(`${String(block.name)} did not open`)
  return closeBlock(type, { ...content, children: content.children.map(again) })
}

const FORMULA = '<semantics><mrow><mi>a</mi><mo>&lt;</mo><mi>b</mi></mrow><annotation encoding="application/x-tex">a &lt; b &amp; c</annotation></semantics>'

const TODAY: readonly (readonly [what: string, content: string])[] = [
  ['a paragraph with a shadow of the theme', wrap('paragraph', '{"textShadow":"natural"}', '<p class="has-natural-text-shadow">x</p>')],
  ['a heading with a shadow of the theme', wrap('heading', '{"textShadow":"natural"}', '<h2 class="wp-block-heading has-natural-text-shadow">x</h2>')],
  ['a paragraph', p('One <strong>two</strong><br>three &amp; <a href="https://example.com/">four</a>')],
  ['an empty paragraph', p('')],
  ['a paragraph with a drop cap', wrap('paragraph', '{"dropCap":true}', '<p class="has-drop-cap">x</p>')],
  ['an aligned paragraph', wrap('paragraph', '{"style":{"typography":{"textAlign":"center"}}}', '<p class="has-text-align-center">x</p>')],
  ['a wide paragraph', wrap('paragraph', '{"align":"wide"}', '<p class="alignwide">x</p>')],
  ['a paragraph at a place that it cannot take', wrap('paragraph', '{"align":"left"}', '<p>x</p>')],
  ['a paragraph from right to left', wrap('paragraph', '{"direction":"rtl","className":"k","style":{"typography":{"textAlign":"center"}}}', '<p class="has-text-align-center k" dir="rtl">One</p>')],
  ['a paragraph with a footnote', p('One<sup data-fn="fn-1" class="fn"><a href="#fn-1" id="fn-1-link">1</a></sup> two')],
  ['a heading', wrap('heading', '', '<h2 class="wp-block-heading">x</h2>')],
  ['a heading of the first level', wrap('heading', '{"level":1}', '<h1 class="wp-block-heading">x</h1>')],
  ['a heading with settings', wrap(
    'heading', '{"className":"is-style-text-display","style":{"spacing":{"margin":{"top":"var:preset|spacing|50","left":"4px"}}}}',
    '<h2 class="wp-block-heading is-style-text-display" style="margin-top:var(--wp--preset--spacing--50);margin-left:4px">x</h2>',
  )],
  ['a list', ul(li('a'), li('b'))],
  ['a list in an item', ul(li('a', ul(li('b', ul(li('c'))))))],
  ['a numbered list', wrap('list', '{"ordered":true}', `<ol class="wp-block-list">${li('a')}</ol>`)],
  ['a numbered list with letters', wrap('list', '{"ordered":true,"type":"upper-alpha"}', `<ol style="list-style-type:upper-alpha" class="wp-block-list">${li('a')}</ol>`)],
  ['a numbered list with plain numbers', wrap('list', '{"ordered":true,"type":"decimal"}', `<ol class="wp-block-list">${li('a')}</ol>`)],
  ['a list that counts down from a number', wrap('list', '{"ordered":true,"start":3,"reversed":true}', `<ol reversed start="3" class="wp-block-list">${li('a')}</ol>`)],
  ['a bulleted list that was numbered', wrap('list', '{"type":"upper-alpha","start":3,"reversed":true}', `<ul class="wp-block-list">${li('a')}</ul>`)],
  ['a quote', wrap('quote', '', `<blockquote class="wp-block-quote">${p('q')}\n\n${p('r')}</blockquote>`)],
  ['a quote with a name', wrap('quote', '{"className":"is-style-plain"}', `<blockquote class="wp-block-quote is-style-plain">${p('q')}<cite>who</cite></blockquote>`)],
  ['a pullquote', wrap('pullquote', '', '<figure class="wp-block-pullquote"><blockquote><p>x</p></blockquote></figure>')],
  ['a pullquote with a name', wrap('pullquote', '{"align":"left"}', '<figure class="wp-block-pullquote alignleft"><blockquote><p>x</p><cite>who</cite></blockquote></figure>')],
  ['code', wrap('code', '', '<pre class="wp-block-code"><code>a &lt; b &amp;&amp; "c"\n  two\n</code></pre>')],
  ['a preformatted text', wrap('preformatted', '', '<pre class="wp-block-preformatted">a  b<br><em>two</em></pre>')],
  ['a poem', wrap('verse', '{"style":{"typography":{"textAlign":"right"}}}', '<pre class="wp-block-verse has-text-align-right">a<br>b</pre>')],
  ['details', wrap('details', '', `<details class="wp-block-details"><summary>s</summary>${p('in')}</details>`)],
  ['open details with a name', wrap('details', '{"showContent":true}', `<details class="wp-block-details" name="7" open><summary></summary>${p('in')}</details>`)],
  ['a formula that is still empty', '<!-- wp:math /-->'],
  ['a formula', wrap('math', '', `<div class="wp-block-math"><math display="block">${FORMULA}</math></div>`)],
  ['a formula that WordPress could not draw', wrap('math', '', '<div class="wp-block-math"><math display="block"><semantics><annotation encoding="application/x-tex">\\frac{a</annotation></semantics></math></div>')],
  ['the place of the footnotes', '<!-- wp:footnotes /-->'],
]

/** What older versions and other programs wrote, and how it is written after a change. */
const OLDER: readonly (readonly [what: string, content: string, today: string])[] = [
  ['a color whose class has its name as it is', wrap('paragraph', '{"textColor":"accent1"}', '<p class="has-accent1-color has-text-color">x</p>'), wrap('paragraph', '{"className":"has-accent1-color","textColor":"accent1"}', '<p class="has-accent1-color has-accent-1-color has-text-color">x</p>')],
  ['a color whose class has its capitals', wrap('paragraph', '{"textColor":"primaryColor2"}', '<p class="has-primaryColor2-color has-text-color">x</p>'), wrap('paragraph', '{"className":"has-primaryColor2-color","textColor":"primaryColor2"}', '<p class="has-primaryColor2-color has-primary-color-2-color has-text-color">x</p>')],
  ['a size whose class has its name as it is', wrap('paragraph', '{"fontSize":"2xl"}', '<p class="has-2xl-font-size">x</p>'), wrap('paragraph', '{"className":"has-2xl-font-size","fontSize":"2xl"}', '<p class="has-2xl-font-size has-2-xl-font-size">x</p>')],
  ['a heading in a color whose class has its name as it is', wrap('heading', '{"textColor":"accent1"}', '<h2 class="wp-block-heading has-accent1-color has-text-color">x</h2>'), wrap('heading', '{"className":"has-accent1-color","textColor":"accent1"}', '<h2 class="wp-block-heading has-accent1-color has-accent-1-color has-text-color">x</h2>')],
  ['a shadow of the letters that the markup does not have', wrap('paragraph', '{"textShadow":"natural"}', '<p>x</p>'), p('x')],
  ['a shadow of a heading that the markup does not have', wrap('heading', '{"textShadow":"natural"}', '<h2 class="wp-block-heading">x</h2>'), wrap('heading', '', '<h2 class="wp-block-heading">x</h2>')],
  ['an empty marker', '<!-- wp:paragraph /-->', p('')],
  ['a paragraph without a line', '<!-- wp:paragraph -->\n<!-- /wp:paragraph -->', p('')],
  ['an anchor that only the markup has', wrap('paragraph', '', '<p id="x">a</p>'), wrap('paragraph', '{"anchor":"x"}', '<p id="x">a</p>')],
  ['a class that only the markup has', wrap('paragraph', '', '<p class="mine">a</p>'), wrap('paragraph', '{"className":"mine"}', '<p class="mine">a</p>')],
  ['a class more than the marker says', wrap('heading', '{"className":"a"}', '<h2 class="b wp-block-heading a">x</h2>'), wrap('heading', '{"className":"a b"}', '<h2 class="wp-block-heading a b">x</h2>')],
  ['a class that the markup does not have', wrap('paragraph', '{"className":"a b"}', '<p class="b">x</p>'), wrap('paragraph', '{"className":"b"}', '<p class="b">x</p>')],
  ['a drop cap that the markup does not have', wrap('paragraph', '{"dropCap":true}', '<p>x</p>'), p('x')],
  ['a direction that only the marker has', wrap('paragraph', '{"direction":"rtl"}', '<p>x</p>'), wrap('paragraph', '{"direction":"rtl"}', '<p dir="rtl">x</p>')],
  ['a direction that only the markup has', wrap('paragraph', '', '<p dir="rtl">x</p>'), wrap('paragraph', '{"direction":"rtl"}', '<p dir="rtl">x</p>')],
  ['a table in a paragraph', wrap('paragraph', '', '<p>a</p>\n<table><tr><td>b</td></tr></table>\n<p>c</p><p>d</p>'), p('a<table><tr><td>b</td></tr></table>c<br>d')],
  ['a style that nothing explains', wrap('paragraph', '', '<p style="color:red">a</p>'), p('<span style="color:red">a</span>')],
  ['a box in a paragraph', wrap('paragraph', '', '<div>a</div>'), p('a')],
  ['two lines in a paragraph', wrap('paragraph', '', '<p>a</p>\n<p>b</p>'), p('a<br>b')],
  ['words next to a line', wrap('paragraph', '', '<p>a</p>b <em title="&eacute;">c</em>'), p('a<br>b <em title="&eacute;">c</em>')],
  ['the old alignment of a paragraph', wrap('paragraph', '{"align":"center","fontSize":"large"}', '<p class="has-text-align-center has-large-font-size">x</p>'), wrap('paragraph', '{"style":{"typography":{"textAlign":"center"}},"fontSize":"large"}', '<p class="has-text-align-center has-large-font-size">x</p>')],
  ['a heading without its class', wrap('heading', '{"level":3}', '<h3>x</h3>'), wrap('heading', '{"level":3}', '<h3 class="wp-block-heading">x</h3>')],
  ['an empty attribute', wrap('heading', '', '<h2 class="wp-block-heading" title="">x</h2>'), wrap('heading', '', '<h2 class="wp-block-heading">x</h2>')],
  ['a list without blocks for its items', wrap('list', '', '<ul>\n<li>a</li>\n<li>b<ul><li>c</li></ul></li>\n</ul>'), ul(li('a'), li('b', ul(li('c'))))],
  ['a numbered list in an old list', wrap('list', '', '<ul><li>a<ol start="3" reversed><li><p>b</p></li></ol></li></ul>'), ul(li('a', wrap('list', '{"ordered":true,"start":3,"reversed":true}', `<ol reversed start="3" class="wp-block-list">${li('b')}</ol>`)))],
  ['a list without its class', wrap('list', '', `<ul>${li('a')}</ul>`), ul(li('a'))],
  ['a quote without blocks', wrap('quote', '', '<blockquote class="wp-block-quote"><p>q</p><h3>h</h3><ul><li>a</li></ul><cite>c</cite></blockquote>'), wrap('quote', '', `<blockquote class="wp-block-quote">${p('q')}\n\n${wrap('heading', '{"level":3}', '<h3 class="wp-block-heading">h</h3>')}\n\n${ul(li('a'))}<cite>c</cite></blockquote>`)],
  ['a quote with loose words', wrap('quote', '', '<blockquote class="wp-block-quote">a <b>b</b></blockquote>'), wrap('quote', '', `<blockquote class="wp-block-quote">${p('a <b>b</b>')}</blockquote>`)],
  ['a pullquote with two lines', wrap('pullquote', '', '<figure class="wp-block-pullquote"><blockquote><p>a</p><p>b</p><cite></cite></blockquote></figure>'), wrap('pullquote', '', '<figure class="wp-block-pullquote"><blockquote><p>a<br>b</p></blockquote></figure>')],
  ['lines without tags', wrap('preformatted', '', '<pre class="wp-block-preformatted">\na\n  b</pre>'), wrap('preformatted', '', '<pre class="wp-block-preformatted">a<br>  b</pre>')],
  ['a value for open', wrap('details', '{"showContent":true}', '<details class="wp-block-details" open="open"><summary>s</summary></details>'), wrap('details', '{"showContent":true}', '<details class="wp-block-details" open><summary>s</summary></details>')],
  ['a formula that only its marker explains', wrap('math', '{"latex":"a \\u003c \\\\frac{a}{b}"}', '<div class="wp-block-math"><math display="block"><mfrac><mi>a</mi><mi>b</mi></mfrac></math></div>'), wrap('math', '', '<div class="wp-block-math"><math display="block"><semantics><mfrac><mi>a</mi><mi>b</mi></mfrac><annotation encoding="application/x-tex">a &lt; \\frac{a}{b}</annotation></semantics></math></div>')],
  ['a formula in its marker alone', '<!-- wp:math {"latex":"x^2"} /-->', wrap('math', '', '<div class="wp-block-math"><math display="block"><semantics><annotation encoding="application/x-tex">x^2</annotation></semantics></math></div>')],
  ['a formula without a box', wrap('math', '', `<math display="block" class="x">${FORMULA}</math>`), wrap('math', '', `<div class="wp-block-math"><math display="block">${FORMULA}</math></div>`)],
]

/** Settings where WordPress writes them. */
const IN_ORDER: readonly (readonly [what: string, content: string])[] = [
  ['the title of a cover', wrap('paragraph', '{"placeholder":"Write title…","style":{"typography":{"textAlign":"center"}},"fontSize":"large"}', '<p class="has-text-align-center has-large-font-size"></p>')],
  ['a paragraph from right to left', wrap('paragraph', '{"direction":"rtl","className":"k","style":{"typography":{"textAlign":"center"}}}', '<p class="has-text-align-center k" dir="rtl">One</p>')],
  ['a paragraph with a lock and a name', wrap('paragraph', '{"lock":{"move":true,"remove":true},"metadata":{"name":"Intro"}}', '<p>One</p>')],
  ['a paragraph with a color', wrap('paragraph', '{"className":"x","backgroundColor":"contrast"}', '<p class="x has-contrast-background-color has-background">Two</p>')],
  ['a list with letters', wrap('list', '{"ordered":true,"type":"upper-alpha"}', `<ol style="list-style-type:upper-alpha" class="wp-block-list">${li('a')}</ol>`)],
  ['a list from a number', wrap('list', '{"ordered":true,"start":3}', `<ol start="3" class="wp-block-list">${li('a')}</ol>`)],
  ['a list that counts down', wrap('list', '{"ordered":true,"reversed":true}', `<ol reversed class="wp-block-list">${li('a')}</ol>`)],
  // The tables of the attributes say these.
  ['everything of a paragraph', wrap('paragraph', '{"dropCap":true,"placeholder":"Text","direction":"rtl","lock":{"move":true},"className":"k"}', '<p class="has-drop-cap k" dir="rtl">One</p>')],
  ['everything of a heading', wrap('heading', '{"level":3,"levelOptions":[2,3],"placeholder":"Title","metadata":{"name":"x"},"className":"k","textColor":"red"}', '<h3 class="wp-block-heading k has-red-color has-text-color">x</h3>')],
  ['everything of a list', wrap('list', '{"ordered":true,"type":"decimal","start":3,"reversed":true,"placeholder":"Item","className":"k"}', `<ol reversed start="3" class="wp-block-list k">${li('a')}</ol>`)],
  ['everything of an item', wrap('list-item', '{"placeholder":"Item","className":"k","textColor":"red"}', '<li class="k has-red-color has-text-color">a</li>')],
  ['everything of details', wrap('details', '{"showContent":true,"placeholder":"More","metadata":{"name":"x"},"className":"k"}', '<details class="wp-block-details k" open><summary>s</summary></details>')],
  ['a quote with a lock and a look', wrap('quote', '{"lock":{"move":true},"className":"k","textColor":"red"}', `<blockquote class="wp-block-quote k has-red-color has-text-color">${p('q')}</blockquote>`)],
  ['a pullquote with a look', wrap('pullquote', '{"align":"left","className":"k","textColor":"red"}', '<figure class="wp-block-pullquote alignleft k has-red-color has-text-color"><blockquote><p>x</p></blockquote></figure>')],
  ['code with a look', wrap('code', '{"className":"k","textColor":"red"}', '<pre class="wp-block-code k has-red-color has-text-color"><code>a</code></pre>')],
  ['a preformatted text with a look', wrap('preformatted', '{"className":"k","textColor":"red"}', '<pre class="wp-block-preformatted k has-red-color has-text-color">a</pre>')],
  ['a poem with a look', wrap('verse', '{"className":"k","textColor":"red"}', '<pre class="wp-block-verse k has-red-color has-text-color">a</pre>')],
  ['a formula with a look', wrap('math', '{"metadata":{"name":"x"},"className":"k"}', `<div class="wp-block-math k"><math display="block">${FORMULA}</math></div>`)],
  ['footnotes with a look', '<!-- wp:footnotes {"metadata":{"name":"x"},"className":"k"} /-->'],
]

const backwards = (values: Attributes): Attributes => Object.fromEntries(Object.entries(values).reverse())

describe('text blocks', () => {
  it.each(TODAY)('opens %s, and writes the same', (_, content) => {
    expect(writeBlocks([again(only(content))])).toBe(content)
  })

  it.each(OLDER)('opens %s, and writes it in the way of today', (_, content, today) => {
    expect(writeBlocks([again(only(content))])).toBe(today)
  })

  it.each([...TODAY, ...OLDER].map(([what, content]) => [what, content] as const))('does not touch %s when nothing changed', (_, content) => {
    const block = only(content)
    expect(writeBlocks([closeBlock(typeOf(block.name), open(content)!, block)])).toBe(content)
  })

  it.each(IN_ORDER)('write the settings of %s in their order, whichever came first', (_, content) => {
    const block = only(content)
    const opened = open(content)!
    expect(writeBlocks([closeBlock(typeOf(block.name), { ...opened, values: backwards(opened.values) })])).toBe(content)
  })

  it('have a new setting where WordPress writes it', () => {
    const content = wrap('heading', '{"placeholder":"Title","className":"k"}', '<h2 class="wp-block-heading k">x</h2>')
    const opened = open(content)!
    expect(writeBlocks([closeBlock(typeOf('core/heading'), { ...opened, values: { ...opened.values, textColor: 'red', lock: { move: true }, levelOptions: [2, 3] } }, only(content))]))
      .toBe(wrap('heading', '{"levelOptions":[2,3],"placeholder":"Title","lock":{"move":true},"className":"k","textColor":"red"}', '<h2 class="wp-block-heading k has-red-color has-text-color">x</h2>'))
  })

  it('know the order of every type', () => {
    expect(textTypes.filter(({ order }) => order === undefined).map(({ name }) => name)).toEqual([])
  })

  it.each([
    ['a paragraph with a block in it', wrap('paragraph', '', `<p>a</p>${p('b')}`)],
    ['a paragraph whose tag has no end', wrap('paragraph', '', '<p>a')],
    ['a heading of another level', wrap('heading', '{"level":3}', '<h2 class="wp-block-heading">x</h2>')],
    ['a heading whose color is no name', wrap('heading', '{"textColor":{"toString":1}}', '<h2 class="wp-block-heading" title="t">x</h2>')],
    ['a heading whose level is no number', wrap('heading', '{"level":{"toString":1}}', '<h2 class="wp-block-heading">x</h2>')],
    ['a paragraph that is nested deeper than any text', wrap('paragraph', '', `${'<b>'.repeat(20_000)}${'</b>'.repeat(20_000)}`)],
    ['a heading with a title', wrap('heading', '', '<h2 class="wp-block-heading" title="t">x</h2>')],
    ['a heading in another size than its marker says', wrap('heading', '{"style":{"typography":{"fontSize":"20px"}}}', '<h2 class="wp-block-heading" style="font-size:21px">x</h2>')],
    ['a numbered list that the marker calls bulleted', wrap('list', '', `<ol class="wp-block-list">${li('a')}</ol>`)],
    ['a list with words between its items', wrap('list', '', `<ul>${li('a')}b</ul>`)],
    ['an item with words behind its list', wrap('list-item', '', `<li title="">a${ul(li('b'))}c</li>`)],
    ['a quote with words behind its blocks', wrap('quote', '', `<blockquote>${p('q')}<p>r</p></blockquote>`)],
    ['code with words next to it', wrap('code', '', '<pre class="wp-block-code"><code>a</code> b</pre>')],
    ['details without a title', wrap('details', '', `<details class="wp-block-details">${p('in')}</details>`)],
    ['footnotes with something in them', wrap('footnotes', '', '<ol><li>x</li></ol>')],
  ])('leaves %s closed', (_, content) => {
    expect(open(content)).toBeNull()
  })

  // Each of these once took longer than a test may.
  it.each([
    ['old lists inside each other', wrap('list', '', `${'<ul><li>a'.repeat(22)}${'</li></ul>'.repeat(22)}`)],
    ['a long gap between two words', wrap('paragraph', '', `<p>a</p>b${' '.repeat(300_000)}c`)],
    ['many classes', wrap('paragraph', `{"className":"${'a '.repeat(150_000)}"}`, `<p class="${'b '.repeat(150_000)}">a</p>`)],
  ])('opens %s in a short time', (_, content) => {
    expect(open(content)).not.toBeNull()
  })

  it('keeps a size that the block itself does not offer', () => {
    const content = '<!-- wp:footnotes {"style":{"dimensions":{"minHeight":"2em"}}} /-->'
    expect(open(content)?.values).toEqual({ style: { dimensions: { minHeight: '2em' } } })
    const box = wrap('details', '{"style":{"dimensions":{"minHeight":"2em"}}}', '<details class="wp-block-details" style="min-height:2em"><summary>s</summary></details>')
    expect(open(box)?.values).toEqual({ style: { dimensions: { minHeight: '2em' } } })
  })

  it('gives the settings that only the markup says', () => {
    expect(open(wrap('details', '', '<details class="wp-block-details" name="faq"><summary>s</summary></details>'))?.values).toEqual({ name: 'faq' })
    expect(open(wrap('math', '', `<div class="wp-block-math"><math display="block">${FORMULA}</math></div>`))?.values).toEqual({ latex: 'a < b & c', mathML: FORMULA })
  })

  it('changes a block of an older version only where somebody changes it', () => {
    const content = wrap('list', '{"className":"x"}', '<ul class="x"><li>a</li></ul>')
    const opened = open(content)!
    const more: Attributes = { ...opened.values, ordered: true }
    expect(writeBlocks([closeBlock(typeOf('core/list'), { ...opened, values: more }, only(content))]))
      .toBe(wrap('list', '{"ordered":true,"className":"x"}', `<ol class="wp-block-list x">${li('a')}</ol>`))
  })

  it('writes the line breaks of a poem as tags, and those of code as they are', () => {
    const close = (name: string) => closeBlock(typeOf(name), { values: {}, fields: { content: 'a\n<b>b</b>' }, children: [] }).parts.join('')
    expect(close('core/verse')).toContain('a<br><b>b</b>')
    expect(close('core/code')).toContain('a\n<b>b</b>')
  })
})
