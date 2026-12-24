import { describe, expect, it } from 'vitest'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Block, type BlockContent } from '../../index.js'
import { dynamicTypes } from '../index.js'
import { siteTypes } from './index.js'

const typeOf = (name: string | null) => siteTypes.find((type) => type.name === name)!
const only = (content: string): Block => readBlocks(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const marker = (name: string, attributes = '') => `<!-- wp:${name} ${attributes && `${attributes} `}/-->`
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const profiles = (attributes: string, classes = '') => wrap('social-links', attributes, `<ul class="wp-block-social-links${classes}">${
  marker('social-link', '{"url":"https://example.com","service":"wordpress"}')}\n\n${marker('social-link', '{"url":"a@example.com","service":"mail"}')}</ul>`)

/** Writes the block and everything in it from what was read, as if somebody had made it here. */
function again(block: Block): Block {
  const type = typeOf(block.name)
  const content = openBlock(type, block)
  if (!content) throw new Error(`${String(block.name)} did not open`)
  return closeBlock(type, { ...content, children: content.children.map(again) })
}

const MENU = wrap('navigation', '', [
  marker('navigation-link', '{"label":"A \\u0026amp; B","url":"https://example.com/a","kind":"custom"}'),
  wrap('navigation-submenu', '{"label":"B","url":"https://example.com/b","kind":"custom"}', marker('navigation-link', '{"label":"C"}')),
  marker('home-link', '{"label":"Home"}'),
].join('\n\n'))

const SAVED: readonly string[] = [
  ...siteTypes.filter(({ name }) => !['core/social-links', 'core/widget-group'].includes(name)).map(({ name }) => marker(name.replace('core/', ''))),
  marker('archives', '{"type":"daily","style":{"dimensions":{"minHeight":"2em"}}}'),
  marker('categories', '{"taxonomy":"post_tag","displayAsDropdown":true}'),
  marker('tag-cloud', '{"largestFontSize":"3.1pt","className":"is-style-outline"}'),
  marker('latest-posts', '{"categories":[{"id":3,"value":"News"}],"order":"asc","orderBy":"title"}'),
  marker('latest-posts', '{"categories":[{"id":3,"value":"Red"},{"id":4,"name":"Blue"}]}'),
  marker('latest-posts', '{"categories":[{"id":3}]}'),
  marker('latest-posts', '{"categories":3}'),
  marker('latest-posts', '{"layout":{"type":"grid","columnCount":3}}'),
  marker('latest-posts', '{"postsToShow":3,"lock":{"move":true,"remove":false},"metadata":{"name":"N"},"align":"wide","className":"c","style":{"spacing":{"margin":{"top":"1px"}}},"backgroundColor":"contrast","textColor":"base","fontSize":"large","fontFamily":"manrope","borderColor":"contrast","layout":{"type":"constrained"},"anchor":"x"}'),
  marker('latest-comments', '{"displayAvatar":false,"displayContent":"none"}'),
  marker('rss', '{"feedURL":"https://example.com/feed","align":"wide","anchor":"feed"}'),
  marker('search', '{"label":"Search","buttonText":"Search"}'),
  marker('search', '{"label":"Search","showLabel":false,"width":25,"widthUnit":"%","buttonText":"\\u003cstrong\\u003eGo\\u003c/strong\\u003e"}'),
  marker('search', '{"label":""}'),
  marker('loginout', '{"redirectToCurrent":false}'),
  marker('breadcrumbs', '{"separator":"7"}'),
  marker('site-title', '{"level":0,"isLink":false}'),
  marker('site-logo', '{"style":{"color":{"duotone":"var:preset|duotone|duotone-1"}}}'),
  marker('avatar', '{"size":40,"style":{"border":{"radius":"20px"}}}'),
  marker('block', '{"ref":12,"content":{"Name":{"content":"x"}}}'),
  marker('pattern', '{"slug":"theme/hero"}'),
  marker('template-part', '{"slug":"header","theme":"mine","tagName":"header"}'),
  marker('legacy-widget', '{"idBase":"text","instance":{"raw":{"title":"x"}}}'),
  marker('navigation', '{"ref":1286,"showSubmenuIcon":false}'),
  marker('navigation', '{"ref":50,"customOverlayBackgroundColor":"#ddeeff","customOverlayTextColor":"#112233"}'),
  marker('navigation', '{"ref":50,"overlayTextColor":"contrast"}'),
  marker('navigation', '{"customTextColor":"#445566","customBackgroundColor":"#ffeedd","customOverlayBackgroundColor":"#ddeeff","customOverlayTextColor":"#112233"}'),
  marker('navigation', '{"textColor":"base","backgroundColor":"contrast","overlayMenu":"never","lock":{"move":true,"remove":false},"metadata":{"name":"N"},"align":"wide","className":"c","style":{"spacing":{"margin":{"top":"1px"}}},"fontSize":"large","fontFamily":"manrope","layout":{"type":"constrained"},"ariaLabel":"L","anchor":"x"}'),
  marker('navigation-link', '{"label":7}'),
  marker('navigation-link', '{"label":"Call","url":"tel:+4930123"}'),
  marker('social-link', '{"url":"https://example.com","service":"nosuchservice"}'),
  MENU,
  wrap('page-list', '', marker('page-list-item', '{"id":2,"label":"Sample","link":"https://example.com/sample","hasChildren":false}')),
  wrap('social-links', '', '<ul class="wp-block-social-links"></ul>'),
  profiles(''),
  profiles('{"size":"has-huge-icon-size","className":"is-style-pill-shape"}', ' has-huge-icon-size is-style-pill-shape'),
  profiles('{"iconColor":"contrast","iconColorValue":"#000000bf"}', ' has-icon-color'),
  profiles('{"iconBackgroundColor":"contrast","iconBackgroundColorValue":"#000000bf"}', ' has-icon-background-color'),
  profiles('{"openInNewTab":true,"showLabels":true}', ' has-visible-labels'),
  profiles('{"customIconColor":"#112233","iconColorValue":"#112233","customIconBackgroundColor":"#ddeeff","iconBackgroundColorValue":"#ddeeff"}', ' has-icon-color has-icon-background-color'),
  profiles('{"customIconColor":"#112233","iconColorValue":"#112233","className":"is-style-logos-only"}', ' has-icon-color is-style-logos-only'),
  profiles('{"layout":{"type":"flex","justifyContent":"center"}}'),
  profiles('{"align":"center"}', ' aligncenter'),
  wrap('widget-group', '', '<h2 class="widget-title"></h2><div class="wp-widget-group__inner-blocks"></div>'),
  wrap('widget-group', '{"title":"News"}', `<h2 class="widget-title">News</h2><div class="wp-widget-group__inner-blocks">${marker('archives')}</div>`),
  wrap('widget-group', '{"title":"Title","className":"one two"}', '<h2 class="widget-title">Title</h2><div class="wp-widget-group__inner-blocks"></div>'),
]

/** Browsers skip the tab. */
const SCRIPT = 'java\\tscript:alert(1)'

describe('blocks about the site', () => {
  it('are in the list of blocks that the server fills', () => {
    expect(dynamicTypes).toEqual(expect.arrayContaining([...siteTypes]))
    expect(siteTypes).toHaveLength(28)
  })

  it.each(SAVED)('opens %s, and writes the same', (content) => {
    const block = only(content)
    const written = again(block)
    expect(writeBlocks([written])).toBe(content)
  })

  it.each(SAVED)('does not touch %s when nothing changed', (content) => {
    const block = only(content)
    expect(writeBlocks([closeBlock(typeOf(block.name), open(content)!, block)])).toBe(content)
  })

  it.each([
    ['a marker with markup in it', wrap('archives', '', '<ul><li>x</li></ul>')],
    ['a block that holds none', wrap('calendar', '', marker('archives'))],
    ['a menu with words in it', wrap('navigation', '', `x${marker('home-link')}`)],
    ['profiles that are no list', wrap('social-links', '', '<div class="wp-block-social-links"></div>')],
    ['profiles with a style that nothing explains', wrap('social-links', '', '<ul class="wp-block-social-links" style="color:red"></ul>')],
    ['widgets with another title than the marker says', wrap('widget-group', '{"title":"a"}', '<h2 class="widget-title">b</h2><div class="wp-widget-group__inner-blocks"></div>')],
    ['widgets with something behind them', wrap('widget-group', '', '<h2 class="widget-title"></h2><div class="wp-widget-group__inner-blocks"></div><p>x</p>')],
    ['widgets with a class that only the title has', wrap('widget-group', '', '<h2 class="widget-title mine"></h2><div class="wp-widget-group__inner-blocks"></div>')],
    ['a link of a menu to a script', marker('navigation-link', `{"label":"x","url":"${SCRIPT}"}`)],
    ['a submenu that leads to a script', marker('navigation-submenu', `{"label":"x","url":"${SCRIPT}"}`)],
    ['a profile that is a script', marker('social-link', `{"url":"${SCRIPT}","service":"x"}`)],
    ['a feed from a script', marker('rss', `{"feedURL":"${SCRIPT}"}`)],
    ['a page that is a script', marker('page-list-item', `{"link":"${SCRIPT}"}`)],
  ])('leaves %s closed', (_, content) => {
    expect(open(content)).toBeNull()
  })

  it('puts the colors of a menu before its other settings', () => {
    const values = { overlayMenu: 'never', className: 'c', customOverlayTextColor: '#112233', customOverlayBackgroundColor: '#ddeeff', backgroundColor: 'contrast', textColor: 'base' }
    expect(writeBlocks([closeBlock(typeOf('core/navigation'), { values, fields: {}, children: [] })]))
      .toBe(marker('navigation', '{"textColor":"base","backgroundColor":"contrast","overlayMenu":"never","customOverlayBackgroundColor":"#ddeeff","customOverlayTextColor":"#112233","className":"c"}'))
  })

  it('knows the category of older posts, and writes it in the way of today after a change', () => {
    const content = marker('latest-posts', '{"categories":"3"}')
    const opened = open(content)!
    expect(opened.values).toEqual({ categories: [{ id: 3 }] })
    expect(writeBlocks([closeBlock(typeOf('core/latest-posts'), opened, only(content))])).toBe(content)
    expect(writeBlocks([closeBlock(typeOf('core/latest-posts'), { ...opened, values: { ...opened.values, order: 'asc' } }, only(content))]))
      .toBe(marker('latest-posts', '{"categories":[{"id":3}],"order":"asc"}'))
  })

  it.each([
    ['blocks', marker('archives')],
    ['words', 'x'],
  ])('leaves older posts with %s in them closed', (_, inside) => {
    expect(open(wrap('latest-posts', '{"categories":"3"}', inside))).toBeNull()
  })

  it('has the texts of a marker as fields, and leaves out those that somebody emptied', () => {
    const block = only(marker('search', '{"label":"Search","width":50,"widthUnit":"%","buttonText":"Go"}'))
    const content = openBlock(typeOf('core/search'), block)!
    expect(content).toEqual({ values: { width: 50, widthUnit: '%' }, fields: { label: 'Search', buttonText: 'Go' }, children: [] })
    expect(writeBlocks([closeBlock(typeOf('core/search'), { ...content, fields: { label: '', buttonText: 'Find' } }, block)]))
      .toBe(marker('search', '{"width":50,"widthUnit":"%","buttonText":"Find"}'))
  })

  it('puts a new setting where WordPress writes it', () => {
    const block = only(marker('search', '{"label":"Search","buttonText":"Go"}'))
    const content = openBlock(typeOf('core/search'), block)!
    expect(writeBlocks([closeBlock(typeOf('core/search'), { ...content, values: { align: 'left', width: 220 } }, block)]))
      .toBe(marker('search', '{"label":"Search","width":220,"buttonText":"Go","align":"left"}'))
  })

  it('writes no address that is a script', () => {
    const link = { values: { url: 'javascript:alert(1)', kind: 'custom' }, fields: { label: 'x' }, children: [] }
    expect(writeBlocks([closeBlock(typeOf('core/navigation-link'), link)])).toBe(marker('navigation-link', '{"label":"x","kind":"custom"}'))
  })

  it('leaves out what everybody knows', () => {
    const { defaults } = typeOf('core/latest-posts')
    expect(writeBlocks([closeBlock(typeOf('core/latest-posts'), { values: { ...defaults, postsToShow: 3 }, fields: {}, children: [] })]))
      .toBe(marker('latest-posts', '{"postsToShow":3}'))
  })

  it('takes a class that only the list of profiles has for a typed one', () => {
    expect(open(profiles('', ' mine'))?.values).toMatchObject({ className: 'mine' })
    expect(open(wrap('social-links', '{"size":"has-small-icon-size"}', '<ul class="has-small-icon-size"></ul>'))?.values).toEqual({ size: 'has-small-icon-size' })
  })
})
