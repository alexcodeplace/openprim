import { describe, expect, it } from 'vitest'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Attributes, type Block, type BlockContent } from '../index.js'
import { textTypes } from '../text/index.js'
import { layoutTypes } from './index.js'

const types = [...layoutTypes, ...textTypes]
const typeOf = (name: string | null) => types.find((type) => type.name === name)!
const only = (content: string): Block => readBlocks(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const group = (attributes: string, inside: string, rest = 'class="wp-block-group"', tag = 'div') => wrap('group', attributes, `<${tag} ${rest}>${inside}</${tag}>`)
const columns = (attributes: string, inside: readonly string[], more = '') => wrap('columns', attributes, `<div class="wp-block-columns${more}">${inside.join('\n\n')}</div>`)
const column = (attributes = '', inside = '', rest = 'class="wp-block-column"') => wrap('column', attributes, `<div ${rest}>${inside}</div>`)

const TITLE = (text: string) => `<span class="wp-block-accordion-heading__toggle-title">${text}</span>`
const ICON = '<span class="wp-block-accordion-heading__toggle-icon" aria-hidden="true">+</span>'
const heading = (attributes: string, inside: string, more = ' has-icon has-icon-right', level = 3) => (
  wrap('accordion-heading', attributes, `<h${level} class="wp-block-accordion-heading${more}"><button type="button" class="wp-block-accordion-heading__toggle">${inside}</button></h${level}>`)
)
const panel = (attributes: string, inside: string) => wrap('accordion-panel', attributes, `<div role="region" class="wp-block-accordion-panel">${inside}</div>`)
const item = (attributes: string, title: string, inside: string, more = '') => wrap('accordion-item', attributes, `<div class="wp-block-accordion-item${more}">${title}\n\n${inside}</div>`)
const accordion = (attributes: string, inside: string, more = '') => wrap('accordion', attributes, `<div role="group" class="wp-block-accordion${more}">${inside}</div>`)
const plainItem = item('', heading('', TITLE('Q') + ICON), panel('', p('A')))

const button = (label: string) => `<button type="button" role="tab">${label}</button>`
const tabList = (attributes: string, labels: readonly string[]) => wrap('tab-list', attributes, `<div role="tablist" class="wp-block-tab-list">${labels.map(button).join('')}</div>`)
const tabPanel = (attributes: string, inside = '') => wrap('tab-panel', attributes, `<section role="tabpanel" tabindex="0" class="wp-block-tab-panel">${inside}</section>`)
const tabs = (attributes: string, list: string, panels: readonly string[], more = '') => (
  wrap('tabs', attributes, `<div class="wp-block-tabs${more}">${list}\n\n${wrap('tab-panels', '', `<div class="wp-block-tab-panels">${panels.join('\n\n')}</div>`)}</div>`)
)

/** Writes the block and everything in it from what was read, as if somebody had made it here. */
function again(block: Block): Block {
  const type = typeOf(block.name)
  const content = openBlock(type, block)
  if (!content) throw new Error(`${String(block.name)} did not open`)
  return closeBlock(type, { ...content, children: content.children.map(again) })
}

const TODAY: readonly (readonly [what: string, content: string])[] = [
  ['an empty group', group('', '')],
  ['a group in the width of the text', group('{"layout":{"type":"constrained"}}', `${p('a')}\n\n${p('b')}`)],
  ['a group with its own width', group('{"layout":{"type":"constrained","contentSize":"300px","justifyContent":"left"}}', p('a'))],
  ['a row', group('{"layout":{"type":"flex","flexWrap":"nowrap"}}', p('a'))],
  ['a stack', group('{"layout":{"type":"flex","orientation":"vertical"}}', p('a'))],
  ['a grid', group('{"layout":{"type":"grid","columnCount":3,"minimumColumnWidth":null}}', p('a'))],
  ['a group in a group', group('{"layout":{"type":"default"}}', group('', p('a')))],
  ['a wide group with colors', group(
    '{"align":"wide","className":"mine","style":{"dimensions":{"minHeight":"3px"},"spacing":{"padding":{"top":"1em"}}},"backgroundColor":"contrast"}', p('a'),
    'class="wp-block-group alignwide mine has-contrast-background-color has-background" style="min-height:3px;padding-top:1em"',
  )],
  ['a group in another element', group('{"tagName":"header"}', p('a'), undefined, 'header')],
  ['a group that sticks to the top', group('{"style":{"position":{"type":"sticky","top":"0px"}}}', p('a'))],
  ['columns', columns('', [column('', p('a')), column('', p('b'))])],
  ['columns with widths', columns('', [column('{"width":"33.33%"}', '', 'class="wp-block-column" style="flex-basis:33.33%"'), column('{"width":"66.66%"}', '', 'class="wp-block-column" style="flex-basis:66.66%"')])],
  ['columns at the bottom', columns('{"verticalAlignment":"bottom"}', [column('{"verticalAlignment":"bottom"}', '', 'class="wp-block-column is-vertically-aligned-bottom"')], ' are-vertically-aligned-bottom')],
  ['columns of which one stretches', columns('{"verticalAlignment":null}', [column('{"verticalAlignment":"stretch"}', '', 'class="wp-block-column is-vertically-aligned-stretch"')])],
  ['columns that stay beside each other', columns('{"isStackedOnMobile":false}', [column()], ' is-not-stacked-on-mobile')],
  ['wide columns', columns('{"align":"wide"}', [column()], ' alignwide')],
  ['columns that were at a side', columns('{"align":"none"}', [column('{"width":"50%"}', '', 'class="wp-block-column" style="flex-basis:50%"')])],
  ['a column in the width of the text', columns('', [column('{"layout":{"type":"constrained"}}', p('a'))])],
  ['a column outside of columns', group('', column('', p('a')))],
  ['a line', wrap('separator', '', '<hr class="wp-block-separator has-alpha-channel-opacity"/>')],
  ['a line of dots', wrap('separator', '{"className":"is-style-dots"}', '<hr class="wp-block-separator has-alpha-channel-opacity is-style-dots"/>')],
  ['a line that is a box', wrap('separator', '{"tagName":"div"}', '<div class="wp-block-separator has-alpha-channel-opacity"></div>')],
  ['a line in a color of the theme', wrap('separator', '{"backgroundColor":"contrast"}', '<hr class="wp-block-separator has-text-color has-contrast-color has-alpha-channel-opacity has-contrast-background-color has-background"/>')],
  ['a line in a color of the theme from before it could be clear', wrap('separator', '{"opacity":"css","backgroundColor":"contrast"}', '<hr class="wp-block-separator has-text-color has-contrast-color has-css-opacity has-contrast-background-color has-background"/>')],
  ['a line in its own color', wrap('separator', '{"style":{"color":{"background":"#112233"}}}', '<hr class="wp-block-separator has-text-color has-alpha-channel-opacity has-background" style="background-color:#112233;color:#112233"/>')],
  ['a line in a gradient of the theme', wrap('separator', '{"gradient":"gradient-1"}', '<hr class="wp-block-separator has-alpha-channel-opacity has-gradient-1-gradient-background has-background"/>')],
  ['a line in its own gradient', wrap('separator', '{"style":{"color":{"gradient":"linear-gradient(135deg,rgb(1,2,3) 0%,rgb(4,5,6) 100%)"}}}', '<hr class="wp-block-separator has-alpha-channel-opacity has-background"/>')],
  ['a gap', wrap('spacer', '', '<div style="height:100px" aria-hidden="true" class="wp-block-spacer"></div>')],
  ['a gap with another height', wrap('spacer', '{"height":"3px"}', '<div style="height:3px" aria-hidden="true" class="wp-block-spacer"></div>')],
  ['a gap of the theme', wrap('spacer', '{"height":"var:preset|spacing|50"}', '<div style="height:var(--wp--preset--spacing--50)" aria-hidden="true" class="wp-block-spacer"></div>')],
  ['a gap in a row', wrap('spacer', '{"width":"0px","style":{"layout":{"flexSize":"60px","selfStretch":"fixed"}}}', '<div style="height:100px;width:0px" aria-hidden="true" class="wp-block-spacer"></div>')],
  ['the end of the introduction', wrap('more', '', '<!--more-->')],
  ['the end of the introduction with words', wrap('more', '{"customText":"Go on"}', '<!--more Go on-->')],
  ['an introduction that only the list shows', wrap('more', '{"customText":"Go on","noTeaser":true}', '<!--more Go on-->\n<!--noteaser-->')],
  ['a new page', wrap('nextpage', '', '<!--nextpage-->')],
  ['an accordion', accordion('', `${plainItem}\n\n${item('', heading('{"level":3}', TITLE('') + ICON), panel('', p('')))}`)],
  ['an accordion that is open', accordion('{"autoclose":true}', item('{"openByDefault":true}', heading('', TITLE('<strong>Q</strong> &amp; A') + ICON), panel('', p('A')), ' is-open'))],
  ['an accordion with icons on the left', accordion('{"iconPosition":"left"}', item('', heading('{"iconPosition":"left"}', ICON + TITLE('Q'), ' has-icon has-icon-left'), panel('', '')))],
  ['an accordion without icons', accordion('{"showIcon":false}', item('', heading('{"showIcon":false}', TITLE('Q'), ''), panel('', '')))],
  ['an accordion of another level', accordion('{"headingLevel":2}', item('', heading('{"level":2}', TITLE('Q') + ICON, undefined, 2), panel('', '')))],
  ['a wide accordion', accordion('{"align":"wide","layout":{"type":"constrained"}}', plainItem, ' alignwide')],
  ['a title with colors, lines and space', wrap(
    'accordion-heading', '{"style":{"color":{"background":"#ddeeff"},"spacing":{"padding":{"top":"7px"}},"border":{"width":"2px","color":"#ff0000"}},"textColor":"contrast"}',
    `<h3 class="wp-block-accordion-heading has-icon has-icon-right has-border-color has-contrast-color has-text-color has-background" style="border-color:#ff0000;border-width:2px;background-color:#ddeeff"><button type="button" class="wp-block-accordion-heading__toggle" style="padding-top:7px">${TITLE('Q')}${ICON}</button></h3>`,
  )],
  ['a title with space of the theme', wrap(
    'accordion-heading', '{"style":{"spacing":{"padding":{"top":"var:preset|spacing|20"}}}}',
    `<h3 class="wp-block-accordion-heading has-icon has-icon-right"><button type="button" class="wp-block-accordion-heading__toggle" style="padding-top:var(--wp--preset--spacing--20)">${TITLE('Q')}${ICON}</button></h3>`,
  )],
  ['a list of tabs with a name', wrap('tab-list', '{"ariaLabel":"7"}', '<div role="tablist" aria-label="7" class="wp-block-tab-list"><button type="button" role="tab"></button><button type="button" role="tab"></button></div>')],
  ['a list of tabs with colors, lines and space', wrap(
    'tab-list', '{"style":{"color":{"background":"#ddeeff"},"spacing":{"padding":{"top":"7px"}},"border":{"width":"2px","color":"#ff0000"}},"textColor":"contrast"}',
    '<div role="tablist" class="wp-block-tab-list"><button class="has-contrast-color has-text-color has-background has-border-color" style="background-color:#ddeeff;border-color:#ff0000;border-width:2px;padding-top:7px" type="button" role="tab">A</button></div>',
  )],
  ['a list of tabs with a line of the theme', wrap('tab-list', '{"style":{"border":{"width":"1px"}},"borderColor":"contrast"}', '<div role="tablist" class="wp-block-tab-list"><button class="has-border-color has-contrast-border-color" style="border-width:1px" type="button" role="tab">A</button></div>')],
  ['a tab with bold words', tabList('', ['A <strong>bold</strong> &amp; &lt;more> "q"'])],
  ['tabs', tabs('', tabList('', ['First', '']), [tabPanel('{"label":"First"}', p('a')), tabPanel('')])],
  ['tabs at the left', tabs('{"activeTabIndex":1,"editorActiveTabIndex":0,"align":"left"}', tabList('{"layout":{"type":"flex","flexWrap":"wrap","justifyContent":"center"}}', ['', '']), [tabPanel('{"layout":{"type":"constrained"}}'), tabPanel('')], ' alignleft')],
  ['the old columns of text', wrap('text-columns', '', '<div class="wp-block-text-columns alignundefined columns-2"><div class="wp-block-column"><p>a <em>b</em></p></div><div class="wp-block-column"><p></p></div></div>')],
  ['the old columns of text with a place', wrap('text-columns', '{"columns":3,"width":"wide"}', '<div class="wp-block-text-columns alignwide columns-3"><div class="wp-block-column"><p>a</p></div></div>')],
]

/** Written by WordPress in another order of classes and attributes. */
const OTHER_ORDER: readonly (readonly [what: string, content: string])[] = [
  ['a group with a name', group('{"anchor":"x","ariaLabel":"y"}', p('a'), 'id="x" aria-label="y" class="wp-block-group"')],
  ['a wide line', wrap('separator', '{"align":"wide"}', '<hr class="wp-block-separator alignwide has-alpha-channel-opacity"/>')],
  ['a line in the middle', wrap('separator', '{"align":"center"}', '<hr class="wp-block-separator aligncenter has-alpha-channel-opacity"/>')],
  ['a gap with space around it', wrap('spacer', '{"height":"var:preset|spacing|40","style":{"spacing":{"margin":{"top":"0","bottom":"0"}}}}', '<div style="margin-top:0;margin-bottom:0;height:var(--wp--preset--spacing--40)" aria-hidden="true" class="wp-block-spacer"></div>')],
]

const OLDER: readonly (readonly [what: string, content: string, today: string])[] = [
  ['a group with an inner box', group('{"backgroundColor":"a"}', `<div class="wp-block-group__inner-container">${p('a')}</div>`, 'class="wp-block-group has-a-background-color has-background"'), group('{"backgroundColor":"a"}', p('a'), 'class="wp-block-group has-a-background-color has-background"')],
  ['an empty group with an inner box', group('', '<div class="wp-block-group__inner-container"></div>'), group('', '')],
  ['a group that takes the width of the page', group('{"layout":{"inherit":true}}', p('a')), group('{"layout":{"inherit":true,"type":"constrained"}}', p('a'))],
  ['a group with both', group('{"layout":{"inherit":true}}', `<div class="wp-block-group__inner-container">${p('a')}</div>`), group('{"layout":{"inherit":true,"type":"constrained"}}', p('a'))],
  ['a group whose least width stands only in the marker', group('{"style":{"dimensions":{"minWidth":"200px"}}}', p('a')), group('{"style":{"dimensions":{"minWidth":"200px"}}}', p('a'), 'class="wp-block-group" style="min-width:200px"')],
  ['a class that only the markup has', columns('', [column()], ' mine'), columns('{"className":"mine"}', [column()], ' mine')],
  ['a column with a width without a unit', column('{"width":33.33}', '', 'class="wp-block-column" style="flex-basis:33.33%"'), column('{"width":"33.33%"}', '', 'class="wp-block-column" style="flex-basis:33.33%"')],
  ['a line from before there was a setting for how clear it is', wrap('separator', '', '<hr class="wp-block-separator has-css-opacity"/>'), wrap('separator', '{"opacity":"css"}', '<hr class="wp-block-separator has-css-opacity"/>')],
]

describe('layout blocks', () => {
  it.each(TODAY)('opens %s, and writes the same', (_, content) => {
    expect(writeBlocks([again(only(content))])).toBe(content)
  })

  it.each(OTHER_ORDER)('opens %s, and takes nothing in it for a class that somebody typed', (_, content) => {
    expect(open(content)?.values).toEqual(expect.not.objectContaining({ className: expect.anything() }))
    expect(open(writeBlocks([again(only(content))]))).toEqual(open(content))
  })

  it.each(OLDER)('opens %s, and writes it in the way of today', (_, content, today) => {
    expect(writeBlocks([again(only(content))])).toBe(today)
  })

  it.each([...TODAY, ...OTHER_ORDER, ...OLDER].map(([what, content]) => [what, content] as const))('does not touch %s when nothing changed', (_, content) => {
    const block = only(content)
    expect(writeBlocks([closeBlock(typeOf(block.name), open(content)!, block)])).toBe(content)
  })

  it.each([
    ['a group in another element than its marker says', group('', p('a'), undefined, 'section')],
    ['a group that is a script', group('{"tagName":"script"}', p('alert(1)'), undefined, 'script')],
    ['old columns of text whose number is none', wrap('text-columns', '{"columns":{"toString":1}}', '<div class="wp-block-text-columns alignundefined columns-2"></div>')],
    ['a group with words between its blocks', group('', `${p('a')}words`)],
    ['a group whose inner box has more in it', group('', `<div class="wp-block-group__inner-container">${p('a')}words</div>`)],
    ['a group of another least width than its marker says', group('{"style":{"dimensions":{"minWidth":"200px"}}}', p('a'), 'class="wp-block-group" style="min-width:3px"')],
    ['a column of another width than its marker says', column('{"width":"50%"}', '', 'class="wp-block-column" style="flex-basis:40%"')],
    ['a line with words in it', wrap('separator', '{"tagName":"div"}', '<div class="wp-block-separator has-alpha-channel-opacity">a</div>')],
    ['a gap of another height than its marker says', wrap('spacer', '{"height":"3px"}', '<div style="height:4px" aria-hidden="true" class="wp-block-spacer"></div>')],
    ['the end of the introduction with other words than its marker says', wrap('more', '{"customText":"a"}', '<!--more b-->')],
    ['a new page with something next to it', wrap('nextpage', '', '<!--nextpage--><p>a</p>')],
    ['a title of another level', heading('{"level":2}', TITLE('Q') + ICON)],
    ['a title with another icon than its marker says', heading('{"showIcon":false}', TITLE('Q') + ICON)],
    ['a tab with something that nothing explains', wrap('tab-list', '', '<div role="tablist" class="wp-block-tab-list"><button type="button" role="tab" disabled>a</button></div>')],
    ['a tab in another color than its marker says', wrap('tab-list', '', '<div role="tablist" class="wp-block-tab-list"><button class="has-background" style="background-color:#ddeeff" type="button" role="tab">A</button></div>')],
    ['a title with other space than its marker says', wrap('accordion-heading', '{"style":{"spacing":{"padding":{"top":"7px"}}}}', `<h3 class="wp-block-accordion-heading has-icon has-icon-right"><button type="button" class="wp-block-accordion-heading__toggle" style="padding-top:8px">${TITLE('Q')}${ICON}</button></h3>`)],
    ['a line in another color than its marker says', wrap('separator', '{"style":{"color":{"background":"#112233"}}}', '<hr class="wp-block-separator has-text-color has-alpha-channel-opacity has-background" style="background-color:#112233;color:#445566"/>')],
    ['old columns of text with two lines in one', wrap('text-columns', '', '<div class="wp-block-text-columns alignundefined columns-2"><div class="wp-block-column"><p>a</p><p>b</p></div></div>')],
  ])('leaves %s closed', (_, content) => {
    expect(open(content)).toBeNull()
  })

  it('keeps the class of a side out of the classes that somebody typed when the side changes', () => {
    const content = columns('{"verticalAlignment":"top"}', [column()], ' are-vertically-aligned-top')
    const opened = open(content)!
    const values: Attributes = { ...opened.values, verticalAlignment: 'center' }
    expect(writeBlocks([closeBlock(typeOf('core/columns'), { ...opened, values }, only(content))]))
      .toBe(columns('{"verticalAlignment":"center"}', [column()], ' are-vertically-aligned-center'))
  })

  it('reads the labels of tabs from the buttons, and does not write them in the marker', () => {
    const opened = open(tabList('', ['A &amp; B', '']))!
    expect(opened.values).toEqual({ tabs: [{ label: 'A &amp; B' }, { label: '' }] })
    const more = { ...opened, values: { tabs: [{ label: 'C' }] } }
    expect(writeBlocks([closeBlock(typeOf('core/tab-list'), more)])).toBe(tabList('', ['C']))
  })

  it.each<[name: string, values: Attributes, expected: readonly string[]]>([
    ['core/group', { allowedBlocks: [], anchor: 'a', layout: { type: 'flex' }, className: 'b', tagName: 'main' }, ['tagName', 'className', 'layout', 'anchor', 'allowedBlocks']],
    ['core/columns', { align: 'wide', isStackedOnMobile: false, verticalAlignment: 'top' }, ['verticalAlignment', 'isStackedOnMobile', 'align']],
    ['core/column', { layout: { type: 'constrained' }, width: '50%', verticalAlignment: 'top' }, ['verticalAlignment', 'width', 'layout']],
    ['core/separator', { textColor: 'a', anchor: 'b', align: 'wide', tagName: 'div', opacity: 'css' }, ['opacity', 'tagName', 'align', 'anchor', 'textColor']],
    ['core/spacer', { style: {}, width: '2px', height: '1px' }, ['height', 'width', 'style']],
    ['core/more', { noTeaser: true, customText: 'a' }, ['customText', 'noTeaser']],
    ['core/accordion', { align: 'wide', headingLevel: 2, autoclose: true, showIcon: false, iconPosition: 'left' }, ['iconPosition', 'showIcon', 'autoclose', 'headingLevel', 'align']],
    ['core/accordion-item', { className: 'a', openByDefault: true }, ['openByDefault', 'className']],
    ['core/accordion-heading', { showIcon: false, iconPosition: 'left', level: 2, openByDefault: true }, ['openByDefault', 'level', 'iconPosition', 'showIcon']],
    ['core/accordion-panel', { className: 'a', templateLock: 'all' }, ['templateLock', 'className']],
    ['core/tabs', { align: 'wide', editorActiveTabIndex: 1, activeTabIndex: 1 }, ['activeTabIndex', 'editorActiveTabIndex', 'align']],
    ['core/tab-list', { ariaLabel: 'a', layout: { type: 'flex' }, textColor: 'b' }, ['textColor', 'layout', 'ariaLabel']],
    ['core/tab-panels', { textColor: 'a', className: 'b' }, ['className', 'textColor']],
    ['core/tab-panel', { layout: { type: 'constrained' }, label: 'a' }, ['label', 'layout']],
    ['core/text-columns', { width: 'wide', columns: 3 }, ['columns', 'width']],
  ])('writes the marker of %s in the order of WordPress', (name, values, expected) => {
    expect(Object.keys(closeBlock(typeOf(name), { values, fields: {}, children: [] }).attributes)).toEqual(expected)
  })

  it('writes both sizes of a gap', () => {
    const block = closeBlock(typeOf('core/spacer'), { values: { height: '10px', width: '20px' }, fields: {}, children: [] })
    expect(writeBlocks([block])).toBe(wrap('spacer', '{"height":"10px","width":"20px"}', '<div style="height:10px;width:20px" aria-hidden="true" class="wp-block-spacer"></div>'))
  })

  it('writes no color for a line that would go on after its declaration', () => {
    const block = closeBlock(typeOf('core/separator'), { values: { style: { color: { background: 'red;position:fixed' } } }, fields: {}, children: [] })
    expect(block.parts.join('')).toBe('\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n')
  })

  it('writes a group only as an element that a box may be', () => {
    const made = (tagName: string) => closeBlock(typeOf('core/group'), { values: { tagName }, fields: {}, children: [] }).parts.join('')
    for (const tag of ['script', 'style', 'textarea', 'svg', 'template', 'constructor']) expect(made(tag)).toBe('\n<div class="wp-block-group"></div>\n')
    expect(made('main')).toBe('\n<main class="wp-block-group"></main>\n')
  })

  it('lets no words begin a marker in the comment they stand in', () => {
    const block = closeBlock(typeOf('core/more'), { values: { customText: 'a <<!-- wp:html {"b":1} ' }, fields: {}, children: [] })
    expect(block.parts.join('')).toBe('\n<!--more a !-- wp:html {"b":1} -->\n')
    expect(only(writeBlocks([block])).children).toEqual([])
  })

  it('lets no words end the comment they stand in', () => {
    const block = closeBlock(typeOf('core/more'), { values: { customText: 'a--><script>' }, fields: {}, children: [] })
    expect(block.parts.join('')).toBe('\n<!--more a><script>-->\n')
    expect(openBlock(typeOf('core/more'), block)?.values).toEqual({ customText: 'a><script>' })
  })
})
