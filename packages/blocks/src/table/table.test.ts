import { describe, expect, it } from 'vitest'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Block, type BlockContent } from '../index.js'
import { isButtonAddress, tableRows, tableTypes } from './index.js'

const typeOf = (name: string | null) => tableTypes.find((type) => type.name === name)!
const only = (content: string): Block => readBlocks(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`

const ROWS = '<tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></tbody>'
const table = (inside = ROWS, attributes = '', figure = 'wp-block-table', grid = ' class="has-fixed-layout"', caption = '') => (
  wrap('table', attributes, `<figure class="${figure}"><table${grid}>${inside}</table>${caption}</figure>`)
)
const button = (attributes = '', text = 'A', link = ' href="https://example.com"', box = 'class="wp-block-button"', classes = '') => (
  wrap('button', attributes, `<div ${box}><a class="wp-block-button__link${classes} wp-element-button"${link}>${text}</a></div>`)
)
const buttons = (attributes: string, classes: string, ...children: string[]) => wrap('buttons', attributes, `<div class="wp-block-buttons${classes}">${children.join('\n\n')}</div>`)

/** Writes the block and everything in it from what was read, as if somebody had made it here. */
function again(block: Block): Block {
  const type = typeOf(block.name)
  const content = openBlock(type, block)
  if (!content) throw new Error(`${String(block.name)} did not open`)
  return closeBlock(type, { ...content, children: content.children.map(again) })
}

const TODAY: readonly (readonly [what: string, content: string])[] = [
  ['a table without rows', '<!-- wp:table /-->'],
  ['a table', table()],
  ['a table with empty cells', table('<tbody><tr><td></td><td></td></tr></tbody>')],
  ['a table with a header, a footer and a caption', table(
    `<thead><tr><th>x</th><th></th></tr></thead>${ROWS}<tfoot><tr><td></td><td>y</td></tr></tfoot>`, '', undefined, undefined, '<figcaption class="wp-element-caption">Cap <em>two</em></figcaption>',
  )],
  ['a table with only a header', table('<thead><tr><th>x</th></tr></thead>')],
  ['columns as wide as their words', table(ROWS, '{"hasFixedLayout":false}', undefined, '')],
  ['a centered column', table('<tbody><tr><td class="has-text-align-center" data-align="center">a</td><td>b</td></tr></tbody>')],
  ['joined cells', table('<tbody><tr><th scope="row" rowspan="2">a</th><td colspan="2">b<br>c</td></tr><tr><td>d</td><td>e</td></tr></tbody>')],
  ['a wide table with stripes', table(ROWS, '{"align":"wide","className":"is-style-stripes"}', 'wp-block-table alignwide is-style-stripes')],
  ['a table beside a text', table(ROWS, '{"align":"left"}', 'wp-block-table alignleft')],
  ['centered words in a table', table(ROWS, '{"style":{"typography":{"textAlign":"center"}}}', undefined, ' class="has-fixed-layout has-text-align-center"')],
  ['a table with colors and lines', table(
    ROWS, '{"style":{"border":{"width":"2px"}},"backgroundColor":"accent-2"}', undefined, ' class="has-accent-2-background-color has-background has-fixed-layout" style="border-width:2px"',
  )],
  ['a table with sizes and colors', wrap(
    'table', '{"style":{"typography":{"lineHeight":"2"}},"backgroundColor":"contrast","textColor":"base","fontSize":"large"}',
    `<figure style="line-height:2" class="wp-block-table has-large-font-size"><table class="has-base-color has-contrast-background-color has-text-color has-background has-fixed-layout">${ROWS}</table><figcaption class="wp-element-caption">Cap</figcaption></figure>`,
  )],
  ['a table with space in it', wrap(
    'table', '{"style":{"typography":{"lineHeight":"2"},"spacing":{"padding":{"top":"7px","right":"7px","bottom":"7px","left":"7px"}}},"fontSize":"large"}',
    `<figure style="padding-top:7px;padding-right:7px;padding-bottom:7px;padding-left:7px;line-height:2" class="wp-block-table has-large-font-size"><table class="has-fixed-layout">${ROWS}</table><figcaption class="wp-element-caption">Cap</figcaption></figure>`,
  )],
  ['buttons', buttons('', '', button(), button('', 'B'))],
  ['no buttons', buttons('', '')],
  ['a wide row of buttons', buttons('{"align":"wide"}', ' alignwide', button())],
  ['centered buttons', buttons('{"layout":{"type":"flex","justifyContent":"center"}}', '', button())],
  ['buttons below each other', buttons('{"layout":{"type":"flex","orientation":"vertical"}}', '', button())],
  ['buttons with a size', buttons('{"fontSize":"large"}', ' has-custom-font-size has-large-font-size', button())],
  ['buttons with an own size', wrap('buttons', '{"style":{"typography":{"fontSize":"21px"}}}', `<div class="wp-block-buttons has-custom-font-size" style="font-size:21px">${button()}</div>`)],
  ['a button', button()],
  ['a new button', button('', '', '')],
  ['a button with everything a link has', button('', 'Go <strong>on</strong>', ' href="/a?b=1&amp;c=2" title="T" target="_blank" rel="noopener"')],
  ['a button that is no link', wrap('button', '{"tagName":"button"}', '<div class="wp-block-button"><button type="button" class="wp-block-button__link wp-element-button">A</button></div>')],
  ['a button that sends a form', wrap('button', '{"tagName":"button","type":"submit"}', '<div class="wp-block-button"><button type="submit" class="wp-block-button__link wp-element-button">A</button></div>')],
  ['a button with a line around it', button('{"className":"is-style-outline"}', undefined, undefined, 'class="wp-block-button is-style-outline"')],
  ['a button with a width', button('{"style":{"dimensions":{"width":"var:preset|dimension|25"}}}')],
  ['a button with colors', button('{"backgroundColor":"accent-2","textColor":"accent-1"}', '', '', undefined, ' has-accent-1-color has-accent-2-background-color has-text-color has-background')],
  ['a button with centered words', button('{"style":{"typography":{"textAlign":"center"}}}', undefined, undefined, undefined, ' has-text-align-center')],
  ['a button in the size of the theme', button('{"fontSize":"large"}', '', '', undefined, ' has-large-font-size has-custom-font-size')],
  ['a button in an own size', button('{"style":{"typography":{"fontSize":"20px"}}}', '', ' style="font-size:20px"', undefined, ' has-custom-font-size')],
  ['a button with corners, a shadow and space', button(
    '{"style":{"border":{"radius":"5px"},"shadow":"var:preset|shadow|natural","spacing":{"padding":{"top":"5px"}}}}', '', ' style="border-radius:5px;padding-top:5px;box-shadow:var(--wp--preset--shadow--natural)"',
  )],
  ['a button with letters below each other', button('{"style":{"typography":{"writingMode":"vertical-rl"}}}', '', '', 'class="wp-block-button" style="writing-mode:vertical-rl"')],
  ['a button in two columns', button('{"style":{"typography":{"textColumns":"2"}}}', '', ' style="column-count:2"', 'class="wp-block-button" style="column-count:2"')],
  ['a button with a height', button('{"style":{"dimensions":{"minHeight":"200px"}}}', '', '', 'class="wp-block-button" style="min-height:200px"')],
  ['a button with an anchor', button('{"anchor":"my-id"}', '', '', 'class="wp-block-button" id="my-id"')],
  ['a button with CSS', button('{"style":{"css":"color: red;"}}', '', '', 'class="wp-block-button has-custom-css"')],
]

/** What older versions and other programs wrote, and how it is written after a change. */
const OLDER: readonly (readonly [what: string, content: string, today: string])[] = [
  ['a table without a figure', wrap('table', '{"align":"center"}', `<table class="wp-block-table aligncenter has-fixed-layout">${ROWS}</table>`), table(ROWS, '{"align":"center"}', 'wp-block-table aligncenter')],
  ['a table whose marker does not say how wide its columns are', table(ROWS, '', undefined, ''), table(ROWS, '{"hasFixedLayout":false}', undefined, '')],
  ['a caption without its class', table(ROWS, '', undefined, undefined, '<figcaption>Cap</figcaption>'), table(ROWS, '', undefined, undefined, '<figcaption class="wp-element-caption">Cap</figcaption>')],
  ['a column with only the class', table('<tbody><tr><td class="has-text-align-right">a</td></tr></tbody>'), table('<tbody><tr><td class="has-text-align-right" data-align="right">a</td></tr></tbody>')],
  ['a figure without its class', wrap('table', '', `<figure><table class="has-fixed-layout">${ROWS}</table></figure>`), table()],
  ['an empty footer', table(`${ROWS}<tfoot></tfoot>`), table()],
  ['buttons that say themselves where they stand', buttons('{"contentJustification":"center"}', ' is-content-justification-center', button()), buttons('{"layout":{"type":"flex","justifyContent":"center"}}', '', button())],
  ['buttons below each other in the old way', buttons('{"orientation":"vertical"}', ' is-vertical', button()), buttons('{"layout":{"type":"flex","orientation":"vertical"}}', '', button())],
  ['buttons at the side of the text', buttons('{"align":"right"}', ' alignright', button()), buttons('{"layout":{"type":"flex","justifyContent":"right"}}', '', button())],
  ['a button without its second class', wrap('button', '', '<div class="wp-block-button"><a class="wp-block-button__link" href="/a">A</a></div>'), button('', 'A', ' href="/a"')],
  ['round corners as a number', wrap('button', '{"borderRadius":5}', '<div class="wp-block-button"><a class="wp-block-button__link" href="/a" style="border-radius:5px">A</a></div>'), button('{"style":{"border":{"radius":"5px"}}}', 'A', ' href="/a" style="border-radius:5px"')],
  ['no round corners', wrap('button', '{"style":{"border":{"radius":0}}}', '<div class="wp-block-button"><a class="wp-block-button__link no-border-radius" href="/a" style="border-radius:0">A</a></div>'), button('{"style":{"border":{"radius":"0px"}}}', 'A', ' href="/a" style="border-radius:0px"')],
  ['a width with classes', wrap('button', '{"width":50}', '<div class="wp-block-button has-custom-width wp-block-button__width-50"><a class="wp-block-button__link wp-element-button" href="/a">A</a></div>'), button('{"style":{"dimensions":{"width":"50%"}}}', 'A', ' href="/a"')],
  ['own colors beside the style', wrap('button', '{"customTextColor":"#112233"}', '<div class="wp-block-button"><a class="wp-block-button__link has-text-color" style="color:#112233">A</a></div>'), button('{"style":{"color":{"text":"#112233"}}}', 'A', ' style="color:#112233"', undefined, ' has-text-color')],
  ['letters that the box sets', wrap('button', '{"className":"is-style-fill","fontSize":"small"}', '<div class="wp-block-button has-custom-font-size is-style-fill has-small-font-size"><a class="wp-block-button__link wp-element-button">A</a></div>'), button('{"className":"is-style-fill","fontSize":"small"}', 'A', '', 'class="wp-block-button is-style-fill"', ' has-small-font-size has-custom-font-size')],
]

describe('tables and buttons', () => {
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

  it.each([
    ['a table with a cell that has a style', table('<tbody><tr><td style="color:red">a</td></tr></tbody>')],
    ['a table with a title', wrap('table', '', `<figure class="wp-block-table" title="t"><table>${ROWS}</table></figure>`)],
    ['a table with a class of its own inside', table(ROWS, '', undefined, ' class="has-fixed-layout mine"')],
    ['a table with its header at the end', table(`${ROWS}<thead><tr><th>x</th></tr></thead>`)],
    ['a table with widths for its columns', table(`<colgroup><col></colgroup>${ROWS}`)],
    ['a table with words behind it', table(ROWS, '', undefined, undefined, 'x')],
    ['a table with a block in it', table(`<tbody><tr><td>${button()}</td></tr></tbody>`)],
    ['buttons with words between them', wrap('buttons', '', `<div class="wp-block-buttons">a${button()}</div>`)],
    ['a button with two links', wrap('button', '', '<div class="wp-block-button"><a href="/a">A</a><a href="/b">B</a></div>')],
    ['a link that the marker calls a button', button('{"tagName":"button"}')],
    ['a button in another color than its marker says', button('{"style":{"color":{"text":"#112233"}}}', 'A', ' style="color:#112234"', undefined, ' has-text-color')],
    ['a button with an address that runs something', button('', 'A', ' href="javascript:alert(1)"')],
    ['a button with an attribute that nobody knows', button('', 'A', ' href="/a" data-x="1"')],
  ])('leaves %s closed', (_, content) => {
    expect(open(content)).toBeNull()
  })

  it.each([
    wrap('button', '{"width":{"toString":1}}', '<div class="wp-block-button"><a class="wp-block-button__link">A</a></div>'),
    buttons('{"contentJustification":{"toString":1}}', '', button()),
  ])('does not break at a setting that is no text: %s', (content) => {
    expect(() => open(content)).not.toThrow()
  })

  it('gives the rows, and where they stand', () => {
    const { values, fields } = open(table('<thead><tr><th class="has-text-align-right" data-align="right">x</th></tr></thead><tbody><tr><td rowspan="2">a</td></tr></tbody>', '', undefined, undefined, '<figcaption class="wp-element-caption">C</figcaption>'))!
    expect(tableRows(values, 'head')).toEqual([{ cells: [{ content: 'x', tag: 'th', align: 'right' }] }])
    expect(tableRows(values, 'body')).toEqual([{ cells: [{ content: 'a', tag: 'td', rowspan: '2' }] }])
    expect(tableRows(values, 'foot')).toEqual([])
    expect(fields).toEqual({ caption: 'C' })
  })

  it('changes only the cell that somebody changed', () => {
    const content = table('\n<tbody>\n  <tr><td>a &amp;amp; b</td><td>c</td></tr>\n</tbody>\n')
    const opened = open(content)!
    const [row] = tableRows(opened.values, 'body')
    const body = [{ cells: [row!.cells[0]!, { ...row!.cells[1]!, content: 'd' }] }]
    expect(writeBlocks([closeBlock(typeOf('core/table'), { ...opened, values: { ...opened.values, body } }, only(content))])).toBe(content.replace('>c<', '>d<'))
  })

  it.each([
    ['core/table', { textColor: 'a', className: 'b', hasFixedLayout: false }, ['hasFixedLayout', 'className', 'textColor']],
    ['core/buttons', { textColor: 'a', layout: { type: 'flex', justifyContent: 'center' }, align: 'wide' }, ['align', 'layout', 'textColor']],
    ['core/button', { className: 'b', textColor: 'a', backgroundColor: 'c', tagName: 'button' }, ['tagName', 'backgroundColor', 'textColor', 'className']],
  ])('writes the marker of %s in the order of WordPress', (name, values, expected) => {
    const rows = [{ cells: [{ content: 'a', tag: 'td' }] }]
    const made = closeBlock(typeOf(name), { values: name === 'core/table' ? { ...values, body: rows } : values, fields: { caption: '', text: 'A' }, children: [] })
    expect(Object.keys(made.attributes)).toEqual(expected)
  })

  it('gives what only the markup of a button says', () => {
    expect(open(button('', 'A', ' href="/a" target="_blank" rel="nofollow"'))?.values).toEqual({ url: '/a', linkTarget: '_blank', rel: 'nofollow' })
  })

  it('never writes an address that runs something', () => {
    const made = closeBlock(typeOf('core/button'), { values: { url: 'javascript:alert(1)' }, fields: { text: 'A' }, children: [] })
    expect(writeBlocks([made])).toBe(button('', 'A', ''))
  })
})

describe('isButtonAddress', () => {
  it.each(['https://example.com', 'HTTP://example.com', 'mailto:a@example.com', 'tel:+123', 'sms:123', '/a', 'a/b:c', '?q=a:b', '#a', '//example.com/a'])('takes %s', (address) => {
    expect(isButtonAddress(address)).toBe(true)
  })

  it.each(['', ' ', 'javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///a', 'ftp://example.com'])('refuses %j', (address) => {
    expect(isButtonAddress(address)).toBe(false)
  })
})
