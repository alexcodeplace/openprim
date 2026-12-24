import { describe, expect, it } from 'vitest'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Block, type BlockContent } from '../index.js'
import { embedServices, embedTypes } from './index.js'

const typeOf = (name: string | null) => embedTypes.find((type) => type.name === name)!
const only = (content: string): Block => readBlocks(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const embed = (attributes: string, classes: string, address: string, caption = '') => (
  wrap('embed', attributes, `<figure class="${classes}"><div class="wp-block-embed__wrapper">\n${address}\n</div>${caption}</figure>`)
)

/** Writes the block from what was read, as if somebody had made it here. */
function again(content: string): string {
  const { name } = only(content)
  return writeBlocks([closeBlock(typeOf(name), open(content)!)])
}

const FILM = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const SHAPE = 'wp-embed-aspect-16-9 wp-has-aspect-ratio'
const FILM_CLASSES = 'wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube'
const film = (more = '', classes = '') => embed(`{"url":"${FILM}","type":"video","providerNameSlug":"youtube","responsive":true${more}}`, FILM_CLASSES + classes, FILM)

const TODAY: readonly (readonly [what: string, content: string])[] = [
  ['an embed that is still empty', '<!-- wp:embed /-->'],
  ['a film', film(`,"className":"${SHAPE}"`, ` ${SHAPE}`)],
  ['a song', embed(
    '{"url":"https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC","type":"rich","providerNameSlug":"spotify","responsive":true,"className":"wp-embed-aspect-21-9 wp-has-aspect-ratio"}',
    'wp-block-embed is-type-rich is-provider-spotify wp-block-embed-spotify wp-embed-aspect-21-9 wp-has-aspect-ratio', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
  )],
  ['a post of a WordPress site', embed(
    '{"url":"https://wordpress.org/news/2024/11/rollins/","type":"wp-embed","providerNameSlug":"wordpress-news"}',
    'wp-block-embed is-type-wp-embed is-provider-wordpress-news wp-block-embed-wordpress-news', 'https://wordpress.org/news/2024/11/rollins/',
  )],
  ['a picture that has no preview', embed(
    '{"url":"https://fotoeffects.smugmug.com/Daily-shots-for-the-dailies/Dailies/6928550_9gMRmv/476011624_EhWjz","type":"photo","providerNameSlug":"smugmug","responsive":true,"previewable":false}',
    'wp-block-embed is-type-photo is-provider-smugmug wp-block-embed-smugmug', 'https://fotoeffects.smugmug.com/Daily-shots-for-the-dailies/Dailies/6928550_9gMRmv/476011624_EhWjz',
  )],
  ['an address with &', embed(
    `{"url":"${FILM}\\u0026t=10s","type":"video","providerNameSlug":"youtube","responsive":true,"className":"${SHAPE}"}`, `${FILM_CLASSES} ${SHAPE}`, `${FILM}&amp;t=10s`,
  )],
  ['a film with a caption', embed(
    `{"url":"${FILM}","type":"video","providerNameSlug":"youtube","responsive":true,"className":"${SHAPE}"}`, `${FILM_CLASSES} ${SHAPE}`, FILM,
    '<figcaption class="wp-element-caption">A <strong>bold</strong> word &amp; more</figcaption>',
  )],
  ['an address without a preview', embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com')],
  ['a post that nobody could reach', embed(
    '{"url":"https://twitter.com/WordPress/status/1","providerNameSlug":"twitter","responsive":true}',
    'wp-block-embed is-provider-twitter wp-block-embed-twitter', 'https://twitter.com/WordPress/status/1',
  )],
  ['a film that keeps its size', embed(
    `{"url":"${FILM}","type":"video","providerNameSlug":"youtube","allowResponsive":false,"responsive":true,"className":""}`, FILM_CLASSES, FILM,
  )],
  ['an embed with a caption', embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com', '<figcaption class="wp-element-caption">My <em>film</em></figcaption>')],
  ['an embed with settings', wrap(
    'embed', '{"url":"https://example.com","style":{"spacing":{"padding":{"top":"4px"}},"dimensions":{"minHeight":"2em"}},"anchor":"a"}',
    '<figure class="wp-block-embed" id="a" style="min-height:2em;padding-top:4px"><div class="wp-block-embed__wrapper">\nhttps://example.com\n</div></figure>',
  )],
  ['HTML', wrap('html', '', '<p>x</p>')],
  ['HTML that is still empty', '<!-- wp:html /-->'],
  ['HTML with a style and a script', wrap('html', '', '<style data-wp-block-html="css">\nb{color:red}\n</style>\n\n<script data-wp-block-html="js">\nconsole.log(1)\n</script>\n\n<b>hi</b> & x')],
  ['HTML that is broken', wrap('html', '', '<div class="a" class="b"><p>a</div> <b')],
  ['HTML with empty lines around it', wrap('html', '', '\n<p>x</p>\n')],
  ['a shortcode', wrap('shortcode', '', '[gallery ids="1"]')],
  ['a shortcode around a text', wrap('shortcode', '', '[box]\n<b>a</b> & b\n[/box]')],
]

const WITH_BLOCK = wrap('html', '', '<div><!-- wp:paragraph --><p>a</p><!-- /wp:paragraph --></div>')
const older = (content: string, service = 'youtube') => content.replaceAll('wp:embed', `wp:core-embed/${service}`)
const AMPERSAND = embed('{"url":"https://example.com/a?b=1\\u0026c=2"}', 'wp-block-embed', 'https://example.com/a?b=1&amp;c=2')
const OLDER_FILM = 'wp-block-embed-youtube wp-block-embed is-provider-youtube'
const filmOfOnce = (more: string, classes: string, caption = '') => embed(`{"url":"${FILM}","providerNameSlug":"youtube","responsive":true${more}}`, `wp-block-embed is-provider-youtube wp-block-embed-youtube${classes}`, FILM, caption)

/** What older versions and other programs wrote, and how it is written after a change. */
const OLDER: readonly (readonly [what: string, content: string, today: string])[] = [
  ['an address with a plain & in the marker', AMPERSAND.replace('\\u0026', '&'), AMPERSAND],
  ['an address with a plain & in the markup', AMPERSAND.replace('&amp;', '&'), AMPERSAND],
  ['an address with a plain & in both', AMPERSAND.replace('\\u0026', '&').replace('&amp;', '&'), AMPERSAND],
  ['an address with &#038;', AMPERSAND.replace('&amp;', '&#038;'), AMPERSAND],
  ['an address that only the markup has', embed('', 'wp-block-embed', 'https://example.com'), embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com')],
  ['an address that only the marker has', '<!-- wp:embed {"url":"https://example.com"} /-->', embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com')],
  ['an address without lines of its own', wrap('embed', '{"url":"https://example.com"}', '<figure class="wp-block-embed"><div class="wp-block-embed__wrapper">https://example.com</div></figure>'), embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com')],
  ['a caption without a class', embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com', '<figcaption>a</figcaption>'), embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com', '<figcaption class="wp-element-caption">a</figcaption>')],
  ['a shortcode on the line of its markers', '<!-- wp:shortcode -->[x]<!-- /wp:shortcode -->', wrap('shortcode', '', '[x]')],
  ['HTML with a block in it', WITH_BLOCK, WITH_BLOCK],
  ['a film from when every service had its own block', older(film()), film()],
  ['an older film with all its settings', older(embed(
    `{"url":"${FILM}","type":"video","providerNameSlug":"youtube","className":"${SHAPE}"}`, `wp-block-embed-youtube wp-block-embed is-type-video is-provider-youtube ${SHAPE}`, FILM,
  )), film(`,"className":"${SHAPE}"`, ` ${SHAPE}`)],
  ['an older film without its shape in the marker', older(embed(
    `{"url":"${FILM}","type":"video","providerNameSlug":"youtube"}`, `wp-block-embed-youtube wp-block-embed is-type-video is-provider-youtube ${SHAPE}`, FILM,
  )), film(`,"className":"${SHAPE}"`, ` ${SHAPE}`)],
  ['an older film with only its address', older(embed(`{"url":"${FILM}"}`, OLDER_FILM, FILM)), filmOfOnce('', '')],
  ['an older film whose kind only the markup says', older(embed(`{"url":"${FILM}"}`, `${OLDER_FILM} is-type-video`, FILM)), filmOfOnce(',"className":"is-type-video"', ' is-type-video')],
  ['an older film with its service', older(embed(`{"url":"${FILM}","providerNameSlug":"youtube"}`, OLDER_FILM, FILM)), filmOfOnce('', '')],
  ['an older film with a caption', older(embed(`{"url":"${FILM}"}`, OLDER_FILM, FILM, '<figcaption>Old</figcaption>')), filmOfOnce('', '', '<figcaption class="wp-element-caption">Old</figcaption>')],
  ['an older embed that is still empty', '<!-- wp:core-embed/youtube /-->', '<!-- wp:embed {"providerNameSlug":"youtube","responsive":true} /-->'],
]

describe('the embed blocks', () => {
  it.each(TODAY)('writes %s again', (_, content) => {
    expect(again(content)).toBe(content)
  })

  it.each(OLDER)('opens %s', (_, content, today) => {
    expect(again(content)).toBe(today)
  })

  it.each([...TODAY, ...OLDER].map(([what, content]) => [what, content] as const))('does not touch %s when nothing changed', (_, content) => {
    const block = only(content)
    expect(writeBlocks([closeBlock(typeOf(block.name), open(content)!, block)])).toBe(content)
  })

  it.each(['left', 'center', 'right', 'wide', 'full'])('opens a film at the place "%s"', (side) => {
    const content = film(`,"align":"${side}"`).replace('wp-block-embed is-type', `wp-block-embed align${side} is-type`)
    expect(open(content)?.values.align).toBe(side)
    expect(again(content)).toContain(`align${side}`)
  })

  it.each([
    ['an embed with another address than its marker says', embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.org')],
    ['an embed with something else in it', embed('{"url":"https://example.com"}', 'wp-block-embed', '<b>https://example.com</b>')],
    ['an embed with words behind its caption', embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com', '<figcaption>a</figcaption>b')],
    ['HTML that stands only in its marker', '<!-- wp:html {"content":"\\u003cimg src=x onerror=alert(1)\\u003e"} /-->'],
    ['a shortcode that stands only in its marker', '<!-- wp:shortcode {"text":"\\u003cimg src=x onerror=alert(1)\\u003e"} /-->'],
    ['an older film whose markup does not name the service', older(embed(`{"url":"${FILM}"}`, 'wp-block-embed-youtube wp-block-embed', FILM))],
    ['an older film with the class of every embed', older(embed(`{"url":"${FILM}"}`, 'wp-block-embed', FILM))],
    ['an older film without markup', `<!-- wp:core-embed/youtube {"url":"${FILM}"} /-->`],
    ['an older embed of a service that never was one', older(film(), 'nosuch')],
    ['an embed with a title', embed('{"url":"https://example.com"}', 'wp-block-embed" title="t', 'https://example.com')],
  ])('leaves %s closed', (_, content) => {
    expect(open(content)).toBeNull()
    expect(writeBlocks(readBlocks(content))).toBe(content)
  })

  it('gives HTML and shortcodes without the lines of the markers', () => {
    expect(open(wrap('html', '', '<p>x</p>'))?.values).toEqual({ content: '<p>x</p>' })
    expect(open(wrap('shortcode', '', '[x]'))?.values).toEqual({ text: '[x]' })
  })

  it('keeps the blocks in HTML as a part of its text', () => {
    const block = only(WITH_BLOCK)
    const values = open(WITH_BLOCK)!.values
    expect(values).toEqual({ content: '<div><!-- wp:paragraph --><p>a</p><!-- /wp:paragraph --></div>' })
    const changed = writeBlocks([closeBlock(typeOf('core/html'), { values: { content: `${String(values.content)}<b>b</b>` }, fields: {}, children: [] }, block)])
    expect(changed).toBe(WITH_BLOCK.replace('</div>', '</div><b>b</b>'))
    expect(only(changed).children).toHaveLength(1)
  })

  it('gives a film with an older name the one of today with the first change', () => {
    const block = only(older(film()))
    const content = open(older(film()))!
    expect(writeBlocks([closeBlock(typeOf('core/embed'), { ...content, values: { ...content.values, align: 'wide' } }, block)]))
      .toBe(film(',"align":"wide"').replace('wp-block-embed is-type', 'wp-block-embed alignwide is-type'))
  })

  it('gives an older name the one of today when only the caption changes, too', () => {
    const block = only(older(film()))
    expect(writeBlocks([closeBlock(typeOf('core/embed'), { ...open(older(film()))!, fields: { caption: 'Mine' } }, block)]))
      .toBe(film().replace('</div>', '</div><figcaption class="wp-element-caption">Mine</figcaption>'))
  })

  it('knows what each service brings along', () => {
    expect(embedServices.size).toBe(32)
    expect(embedServices.get('youtube')).toEqual({ providerNameSlug: 'youtube', responsive: true })
    expect(embedServices.get('smugmug')).toEqual({ providerNameSlug: 'smugmug', responsive: true, previewable: false })
    expect(embedServices.get('bluesky')).toEqual({ providerNameSlug: 'bluesky' })
  })

  it('writes the attributes in the order of WordPress, also after a change', () => {
    const block = only(film(`,"className":"${SHAPE}"`, ` ${SHAPE}`))
    const content = openBlock(typeOf('core/embed'), block)!
    const { attributes } = closeBlock(typeOf('core/embed'), { ...content, values: { ...content.values, className: '', align: 'wide', allowResponsive: false } }, block)
    expect(Object.keys(attributes)).toEqual(['url', 'type', 'providerNameSlug', 'allowResponsive', 'responsive', 'align', 'className'])
  })

  it('writes an embed without an address as an empty one', () => {
    const { attributes, parts } = closeBlock(typeOf('core/embed'), { values: {}, fields: { caption: '' }, children: [] })
    expect([attributes, parts]).toEqual([{}, []])
  })
})
