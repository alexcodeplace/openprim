import { describe, expect, it } from 'vitest'
import { sameMarkup } from '../html/index.js'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Block, type BlockContent } from '../index.js'
import { textTypes } from '../text/index.js'
import { iconPictures, linkAddress, mediaAddress, mediaTypes, pictureAddress } from './index.js'
import { SAMPLES } from './samples.js'

const types = [...mediaTypes, ...textTypes]
const typeOf = (name: string | null) => types.find((type) => type.name === name)!
const blocksIn = (content: string): Block[] => readBlocks(content).filter(({ name }) => name !== null)
const only = (content: string): Block => blocksIn(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)

/** Writes the block and everything in it from what was read, as if somebody had made it here. */
function again(block: Block): Block {
  const type = typeOf(block.name)
  const content = openBlock(type, block)
  if (!content) throw new Error(`${String(block.name)} did not open`)
  return closeBlock(type, { ...content, children: content.children.map(again) })
}

/** What the marker says beside the values that everybody knows. */
const said = ({ name, attributes }: Block) => {
  const { defaults } = typeOf(name)
  return Object.fromEntries(Object.entries(attributes).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(defaults[key])))
}

/** The order of classes and attributes does not count, for WordPress neither. */
function expectSame(found: Block, wanted: Block): void {
  expect(found.name).toBe(wanted.name)
  expect(said(found)).toEqual(said(wanted))
  if (!sameMarkup(found.parts, wanted.parts)) expect(found.parts).toEqual(wanted.parts)
  expect(found.children).toHaveLength(wanted.children.length)
  found.children.forEach((child, index) => expectSame(child, wanted.children[index]!))
}

const U = 'https://example.com/a.png'
const FILM = 'https://example.com/a.mp4'
/** A picture that stands in its address. */
const DATA = 'data:image/png;base64,iVBORw0KGgo='
const SPAN = '<span aria-hidden="true" class="wp-block-cover__background has-background-dim"></span>'
const HALF_DARK = '<div class="wp-block-cover">'
const INNER = `<div class="wp-block-cover__inner-container">${p('t')}</div></div>`
/** What a cover has for a film from another site. */
const foreign = (address: string) => `<figure class="wp-block-cover__video-background wp-block-cover__embed-background wp-block-embed"><div class="wp-block-embed__wrapper">${address}</div></figure>`
const MEDIA = `<figure class="wp-block-media-text__media"><img src="${U}" alt=""/></figure>`
const TEXTS = `<div class="wp-block-media-text__content">${p('t')}</div>`
const TRACK = '<!-- wp:playlist-track {"src":"https://example.com/a.mp3"} /-->'
const LIST = 'wp-block-playlist__tracklist'

/** The names that a WordPress site lists at `/wp/v2/icons`, without `core/`. */
const WORDPRESS_ICONS = [
  'arrow-down', 'arrow-down-left', 'arrow-down-right', 'arrow-left', 'arrow-right', 'arrow-up', 'arrow-up-left', 'arrow-up-right',
  'asterisk', 'at-symbol', 'audio', 'bell', 'block-default', 'block-meta', 'block-table', 'calendar', 'capture-photo', 'capture-video',
  'cart', 'category', 'caution', 'chart-bar', 'check', 'chevron-down', 'chevron-down-small', 'chevron-left', 'chevron-left-small',
  'chevron-right', 'chevron-right-small', 'chevron-up', 'chevron-up-down', 'chevron-up-small', 'comment', 'cover', 'create',
  'desktop', 'download', 'drawer-left', 'drawer-right', 'envelope', 'error', 'external', 'file', 'folder', 'gallery', 'group',
  'heading', 'help', 'home', 'image', 'info', 'key', 'language', 'map-marker', 'menu', 'mobile', 'more-horizontal', 'more-vertical',
  'next', 'paragraph', 'payment', 'pencil', 'people', 'plus', 'plus-circle', 'post-comments', 'previous', 'published', 'quote',
  'receipt', 'rss', 'scheduled', 'search', 'settings', 'shadow', 'share', 'shield', 'shuffle', 'star-empty', 'star-filled', 'star-half',
  'store', 'styles', 'symbol', 'symbol-filled', 'table', 'tablet', 'tag', 'tip', 'upload', 'verse',
]

/** Forms that public documentation shows, or that follow from the samples. */
const MORE: readonly (readonly [what: string, content: string])[] = [
  ['a picture in a figure of its own', wrap('image', '', `<figure class="wp-block-image"><img src="${U}" alt="x"/></figure>`)],
  ['a picture with a link in a new tab', wrap('image', '{"linkDestination":"custom"}', `<figure class="wp-block-image"><a class="k" href="/b?c=1&amp;d=2" target="_blank" rel="noreferrer noopener"><img src="${U}" alt=""/></a></figure>`)],
  ['a picture that leads to a mail', wrap('image', '{"linkDestination":"custom"}', `<figure class="wp-block-image"><a href="mailto:a@example.com"><img src="${U}" alt=""/></a></figure>`)],
  ['a picture that stands in its address', wrap('image', '', `<figure class="wp-block-image"><img src="${DATA}" alt=""/></figure>`)],
  ['a cover with a picture that stands in its address', wrap('cover', `{"url":"${DATA}","dimRatio":50}`, `${HALF_DARK}<img class="wp-block-cover__image-background" alt="" src="${DATA}" data-object-fit="cover"/>${SPAN}${INNER}`)],
  ['the same, fixed', wrap('cover', `{"url":"${DATA}","hasParallax":true,"dimRatio":50}`, `<div class="wp-block-cover has-parallax"><div class="wp-block-cover__image-background has-parallax" style="background-position:50% 50%;background-image:url(${DATA})"></div>${SPAN}${INNER}`)],
  ['a cover with a film from another site', wrap('cover', '{"url":"https://example.com/watch?v=1\\u0026t=2","alt":"x","dimRatio":50,"backgroundType":"embed-video","focalPoint":{"x":0.2,"y":0.3}}', `${HALF_DARK}${foreign('https://example.com/watch?v=1&amp;t=2')}${SPAN}${INNER}`)],
  ['media and text that lead to a call', wrap('media-text', '{"mediaType":"image","linkDestination":"custom"}', `<div class="wp-block-media-text is-stacked-on-mobile"><figure class="wp-block-media-text__media"><a href="tel:+123"><img src="${DATA}" alt=""/></a></figure>${TEXTS}</div>`)],
  ['a sound with words for old browsers', wrap('audio', '', '<figure class="wp-block-audio"><audio controls loading="lazy" src="/a.mp3">no <a href="/a.mp3">sound</a></audio></figure>')],
  ['a film with subtitles and words for old browsers', wrap('video', '{"tracks":[{"src":"/en.vtt","label":"English","srcLang":"en","kind":"subtitles"}]}', `<figure class="wp-block-video"><video controls crossorigin="anonymous" poster="${DATA}" src="/a.mp4"><track src="/en.vtt" label="English" srclang="en" kind="subtitles"/><p>no film</p></video></figure>`)],
  ['a gallery with a caption', wrap('gallery', '', `<figure class="wp-block-gallery has-nested-images columns-default is-cropped"><!-- wp:image -->\n<figure class="wp-block-image"><img src="${U}" alt=""/></figure>\n<!-- /wp:image --><figcaption class="blocks-gallery-caption wp-element-caption">c</figcaption></figure>`)],
  ['a film with a caption and a picture', wrap('video', '', `<figure class="wp-block-video"><video controls poster="${U}" src="${FILM}"></video><figcaption class="wp-element-caption">c <em>d</em></figcaption></figure>`)],
  ['a sound from the same site', wrap('audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3"></audio></figure>')],
  ['a file whose name has formats', wrap('file', `{"href":"${U}","displayPreview":true}`, `<div class="wp-block-file"><object class="wp-block-file__embed" data="${U}" type="application/pdf" style="width:100%;height:600px" aria-label="R&amp;D 2 &quot;x&quot;"></object><a href="${U}">R&amp;D <strong>2</strong> "x"</a><a href="${U}" class="wp-block-file__button wp-element-button" download>Get</a></div>`)],
  ['a cover with a gradient', wrap('cover', '{"gradient":"dawn","isDark":false}', `<div class="wp-block-cover is-light"><span aria-hidden="true" class="wp-block-cover__background has-background-dim-100 has-background-dim has-background-gradient has-dawn-gradient-background"></span>${INNER}`)],
  ['a cover with a film and a picture before it', wrap('cover', `{"url":"${FILM}","dimRatio":50,"backgroundType":"video"}`, `${HALF_DARK}<video class="wp-block-cover__video-background intrinsic-ignore" autoplay muted loop playsinline src="${FILM}" poster="${U}" data-object-fit="cover"></video>${SPAN}${INNER}`)],
  ['a playlist with a caption', wrap('playlist', '{"caption":"c"}', `<figure class="wp-block-playlist"><ol class="${LIST} ${LIST}-show-numbers">${TRACK}</ol><figcaption class="wp-element-caption">c</figcaption></figure>`)],
  ['an icon with settings', '<!-- wp:icon {"icon":"core/info","flipHorizontal":true,"rotation":90,"ariaLabel":"Note"} /-->'],
  ['an icon that nobody knows', '<!-- wp:icon {"icon":"mine/zebra"} /-->'],
]

/** What older versions and other programs wrote, and how it is written after a change. */
const OLDER: readonly (readonly [what: string, content: string, today: string])[] = [
  [
    'a picture without a word for people who cannot see it', wrap('image', '{"sizeSlug":"large","linkDestination":"none"}', '<figure class="wp-block-image size-large"><img/></figure>'),
    wrap('image', '{"sizeSlug":"large","linkDestination":"none"}', '<figure class="wp-block-image size-large"><img alt=""/></figure>'),
  ],
  [
    'a picture in a box', wrap('image', '{"align":"left","id":5,"className":"k"}', `<div class="wp-block-image k"><figure class="alignleft"><img src="${U}" alt="" class="wp-image-5"/><figcaption>c</figcaption></figure></div>`),
    wrap('image', '{"align":"left","id":5,"className":"k"}', `<figure class="wp-block-image alignleft k"><img src="${U}" alt="" class="wp-image-5"/><figcaption class="wp-element-caption">c</figcaption></figure>`),
  ],
  [
    'a picture whose size is a number', wrap('image', '{"width":300,"height":200}', `<figure class="wp-block-image is-resized"><img src="${U}" alt="" width="300" height="200"/></figure>`),
    wrap('image', '{"width":"300px","height":"200px"}', `<figure class="wp-block-image is-resized"><img src="${U}" alt="" style="width:300px;height:200px"/></figure>`),
  ],
  [
    'a gallery without blocks', wrap('gallery', '{"ids":[7,8],"linkTo":"file"}', `<figure class="wp-block-gallery columns-2 is-cropped"><ul class="blocks-gallery-grid"><li class="blocks-gallery-item"><figure><a href="${U}"><img src="${U}" alt="x" data-id="7" data-full-url="${U}" data-link="/a/" class="wp-image-7"/></a><figcaption class="blocks-gallery-item__caption">c</figcaption></figure></li><li class="blocks-gallery-item"><figure><img src="/b.png" alt="" data-id="8" class="wp-image-8"/></figure></li></ul><figcaption class="blocks-gallery-caption">all</figcaption></figure>`),
    wrap('gallery', '{"linkTo":"media","columns":2}', `<figure class="wp-block-gallery has-nested-images columns-2 is-cropped">${wrap('image', '{"id":7,"sizeSlug":"large","linkDestination":"media"}', `<figure class="wp-block-image size-large"><a href="${U}"><img src="${U}" alt="x" class="wp-image-7"/></a><figcaption class="wp-element-caption">c</figcaption></figure>`)}\n\n${wrap('image', '{"id":8,"sizeSlug":"large","linkDestination":"media"}', '<figure class="wp-block-image size-large"><img src="/b.png" alt="" class="wp-image-8"/></figure>')}<figcaption class="blocks-gallery-caption wp-element-caption">all</figcaption></figure>`),
  ],
  [
    'the first kind of gallery', wrap('gallery', '', '<ul class="wp-block-gallery columns-1 is-cropped"><li class="blocks-gallery-item"><figure><img src="/b.png" alt=""/></figure></li></ul>'),
    wrap('gallery', '{"columns":1}', `<figure class="wp-block-gallery has-nested-images columns-1 is-cropped">${wrap('image', '{"sizeSlug":"large","linkDestination":"none"}', '<figure class="wp-block-image size-large"><img src="/b.png" alt=""/></figure>')}</figure>`),
  ],
  ['a player without a sound', wrap('audio', '', '<figure class="wp-block-audio"><audio controls></audio></figure>'), '<!-- wp:audio /-->'],
  [
    'a sound whose caption has no class', wrap('audio', '', '<figure class="wp-block-audio"><audio controls="controls" src="/a.mp3"></audio><figcaption>c</figcaption></figure>'),
    wrap('audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3"></audio><figcaption class="wp-element-caption">c</figcaption></figure>'),
  ],
  [
    'a film that says the usual', wrap('video', '', '<figure class="wp-block-video"><video controls preload="metadata" src="/a.mp4"></video></figure>'),
    wrap('video', '', '<figure class="wp-block-video"><video controls src="/a.mp4"></video></figure>'),
  ],
  [
    'a file with a plain button and a longer name for its preview',
    wrap('file', '{"href":"/a.pdf","displayPreview":true}', '<div class="wp-block-file"><object class="wp-block-file__embed" data="/a.pdf" type="application/pdf" style="width:100%;height:600px" aria-label="Embed of a."></object><a href="/a.pdf">a</a><a href="/a.pdf" class="wp-block-file__button" download>Get</a></div>'),
    wrap('file', '{"href":"/a.pdf","displayPreview":true}', '<div class="wp-block-file"><object class="wp-block-file__embed" data="/a.pdf" type="application/pdf" style="width:100%;height:600px" aria-label="a"></object><a href="/a.pdf">a</a><a href="/a.pdf" class="wp-block-file__button wp-element-button" download>Get</a></div>'),
  ],
  [
    'a cover with its picture behind the color', wrap('cover', `{"url":"${U}","dimRatio":50}`, `${HALF_DARK}${SPAN}<img class="wp-block-cover__image-background" alt="" src="${U}" data-object-fit="cover"/>${INNER}`),
    wrap('cover', `{"url":"${U}","dimRatio":50}`, `${HALF_DARK}<img class="wp-block-cover__image-background" alt="" src="${U}" data-object-fit="cover"/>${SPAN}${INNER}`),
  ],
  [
    'a cover with its picture in a style', wrap('cover', `{"url":"${U}"}`, `<div class="wp-block-cover has-background-dim" style="background-image:url(${U})">${INNER}`),
    wrap('cover', `{"url":"${U}","dimRatio":50}`, `${HALF_DARK}<img class="wp-block-cover__image-background" alt="" src="${U}" data-object-fit="cover"/>${SPAN}${INNER}`),
  ],
  [
    'media and text that do not stack', wrap('media-text', '{"mediaType":"image"}', `<div class="wp-block-media-text">${MEDIA}${TEXTS}</div>`),
    wrap('media-text', '{"mediaType":"image","isStackedOnMobile":false}', `<div class="wp-block-media-text">${MEDIA}${TEXTS}</div>`),
  ],
  [
    'a picture that fills its half as a background', wrap('media-text', '{"mediaType":"image","imageFill":true}', `<div class="wp-block-media-text is-stacked-on-mobile is-image-fill"><figure class="wp-block-media-text__media" style="background-image:url(${U});background-position:50% 50%"><img src="${U}" alt=""/></figure>${TEXTS}</div>`),
    wrap('media-text', '{"mediaType":"image","imageFill":true}', `<div class="wp-block-media-text is-stacked-on-mobile is-image-fill-element"><figure class="wp-block-media-text__media"><img src="${U}" alt="" style="object-position:50% 50%"/></figure>${TEXTS}</div>`),
  ],
  ['a playlist without markup', '<!-- wp:playlist /-->', wrap('playlist', '', `<figure class="wp-block-playlist"><ol class="${LIST} ${LIST}-show-numbers"></ol></figure>`)],
]

describe('media blocks', () => {
  it.each([...SAMPLES, ...MORE])('opens %s, and writes the same', (_, content) => {
    for (const block of blocksIn(content)) expectSame(again(block), block)
  })

  it.each(SAMPLES)('writes the marker of %s in the order of WordPress', (_, content) => {
    const check = (block: Block): void => {
      const type = mediaTypes.find(({ name }) => name === block.name)
      const opened = type && openBlock(type, block)
      block.children.forEach(check)
      if (!type || !opened) return
      // In whatever order somebody chose the settings.
      const values = Object.fromEntries(Object.entries(opened.values).reverse())
      expect(Object.keys(said(closeBlock(type, { ...opened, values })))).toEqual(Object.keys(said(block)))
    }
    blocksIn(content).forEach(check)
  })

  it.each(OLDER)('opens %s, and writes it in the way of today', (_, content, today) => {
    expectSame(again(only(content)), only(today))
  })

  it.each([...SAMPLES, ...MORE, ...OLDER].map(([what, content]) => [what, content] as const))('does not touch %s when nothing changed', (_, content) => {
    for (const block of blocksIn(content)) expect(writeBlocks([closeBlock(typeOf(block.name), openBlock(typeOf(block.name), block)!, block)])).toBe(writeBlocks([block]))
  })

  it.each([
    ['a picture with something beside it', wrap('image', '', `<figure class="wp-block-image"><img src="${U}" alt=""/><p>x</p></figure>`)],
    ['a picture with a setting that nobody knows', wrap('image', '', `<figure class="wp-block-image"><img src="${U}" alt="" loading="lazy"/></figure>`)],
    ['a gallery with words between its pictures', wrap('gallery', '', '<figure class="wp-block-gallery has-nested-images columns-default is-cropped">x</figure>')],
    ['an older gallery with something else in it', wrap('gallery', '', '<figure class="wp-block-gallery"><ul><li><figure><img src="/a.png" alt=""/></figure><p>x</p></li></ul></figure>')],
    ['a player that runs something', wrap('audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3" onplay="x()"></audio></figure>')],
    ['a player whose words run something', wrap('video', '', '<figure class="wp-block-video"><video controls src="/a.mp4"><img src="/a.png" onerror="x()"/></video></figure>')],
    ['a cover with other markup for its film', wrap('cover', '{"url":"https://example.com/watch","dimRatio":50,"backgroundType":"embed-video"}', `${HALF_DARK}<figure class="film"><div>https://example.com/watch</div></figure>${SPAN}${INNER}`)],
    ['a cover that names another film than its markup', wrap('cover', '{"url":"https://example.com/watch","dimRatio":50,"backgroundType":"embed-video"}', `${HALF_DARK}${foreign('https://example.com/other')}${SPAN}${INNER}`)],
    ['a cover with a film from another site that runs something', wrap('cover', '{"url":"/a","dimRatio":50,"backgroundType":"embed-video"}', `${HALF_DARK}<script>x()</script>${SPAN}${INNER}`)],
    ['a player with a page in an attribute', wrap('audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3"><iframe srcdoc="&lt;script&gt;x()&lt;/script&gt;"></iframe></audio></figure>')],
    ['a player with a button that runs something', wrap('audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3"><form><button formaction="javascript:x()">x</button></form></audio></figure>')],
    ['a player with a drawing that runs something', wrap('audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3"><svg><a><animate attributeName="href" to="javascript:x()"/></a></svg></audio></figure>')],
    ['a playlist whose caption stands only in its marker', '<!-- wp:playlist {"caption":"\\u003cimg src=x onerror=x()\\u003e"} /-->'],
    ['a playlist without the caption of its marker', wrap('playlist', '{"caption":"\\u003cimg src=x onerror=x()\\u003e"}', `<figure class="wp-block-playlist"><ol class="${LIST} ${LIST}-show-numbers">${TRACK}</ol></figure>`)],
    ['a file with two names', wrap('file', '{"href":"/a.pdf"}', '<div class="wp-block-file"><a href="/a.pdf">a</a><a href="/a.pdf">b</a></div>')],
    ['a cover whose marker names another picture', wrap('cover', '{"url":"/b.png","dimRatio":50}', `${HALF_DARK}<img class="wp-block-cover__image-background" alt="" src="/a.png" data-object-fit="cover"/>${SPAN}${INNER}`)],
    ['an icon with markup', wrap('icon', '', '<svg></svg>')],
    ['a track with markup', wrap('playlist-track', '', '<li>x</li>')],
  ])('leaves %s closed', (_, content) => {
    expect(open(content)).toBeNull()
  })

  it.each([
    ['image', '', '<figure class="wp-block-image"><img src="javascript:x" alt=""/></figure>'],
    ['image', '', `<figure class="wp-block-image"><a href="java&#10;script:x"><img src="${U}" alt=""/></a></figure>`],
    ['image', '', '<figure class="wp-block-image"><img src="data:image/svg+xml;base64,x" alt=""/></figure>'],
    ['image', '', `<figure class="wp-block-image"><a href="${DATA}"><img src="${U}" alt=""/></a></figure>`],
    ['audio', '', '<figure class="wp-block-audio"><audio controls src="/a.mp3"><a href="javascript:x">x</a></audio></figure>'],
    ['cover', '{"url":"data:text/html;base64,x","dimRatio":50}', `${HALF_DARK}<img class="wp-block-cover__image-background" alt="" src="data:text/html;base64,x" data-object-fit="cover"/>${SPAN}${INNER}`],
    ['cover', `{"url":"${DATA}","dimRatio":50,"backgroundType":"video"}`, `${HALF_DARK}<video class="wp-block-cover__video-background intrinsic-ignore" autoplay muted loop playsinline src="${DATA}" data-object-fit="cover"></video>${SPAN}${INNER}`],
    ['cover', '{"url":"javascript:x","dimRatio":50,"backgroundType":"embed-video"}', `${HALF_DARK}${foreign('javascript:x')}${SPAN}${INNER}`],
    ['audio', '', '<figure class="wp-block-audio"><audio controls src="data:audio/mpeg,x"></audio></figure>'],
    ['video', '', '<figure class="wp-block-video"><video controls poster="javascript:x" src="/a.mp4"></video></figure>'],
    ['video', '{"tracks":[{"src":"javascript:x"}]}', '<figure class="wp-block-video"><video controls src="/a.mp4"></video></figure>'],
    ['file', '{"href":"javascript:x"}', '<div class="wp-block-file"><a href="javascript:x">x</a></div>'],
    ['cover', '{"url":"javascript:x","useFeaturedImage":true,"dimRatio":50}', `<div class="wp-block-cover">${SPAN}${INNER}`],
    ['media-text', '{"mediaLink":"javascript:x"}', `<div class="wp-block-media-text is-stacked-on-mobile">${MEDIA}${TEXTS}</div>`],
    ['playlist-track', '{"image":" javascript:x"}', ''],
  ])('does not open %s %s with an address that is not a page or a file', (name, attributes, html) => {
    expect(open(wrap(name, attributes, html))).toBeNull()
  })

  it('takes no name that every object has for a kind of link', () => {
    const content = wrap('gallery', '{"linkTo":"constructor"}', '<ul class="wp-block-gallery columns-1 is-cropped"><li class="blocks-gallery-item"><figure><img src="/b.png" alt=""/></figure></li></ul>')
    const opened = open(content)
    expect(opened?.values.linkTo).toBe('constructor')
    expect(opened?.children[0]?.attributes.linkDestination).toBe('none')
  })

  it('writes no address that a page may not load', () => {
    const write = (name: string, values: BlockContent['values']) => closeBlock(typeOf(`core/${name}`), { values, fields: {}, children: [] }).parts.join('')
    const bad = 'javascript:x'
    expect([
      write('image', { url: bad, href: bad }), write('audio', { src: bad }), write('video', { src: '/a.mp4', poster: bad, tracks: [{ src: bad }] }),
      write('file', { href: bad }), write('cover', { url: bad }), write('cover', { url: bad, hasParallax: true }), write('cover', { url: bad, backgroundType: 'embed-video' }), write('media-text', { mediaUrl: bad, href: bad }),
    ].join('')).not.toContain('javascript')
    expect(write('cover', { url: '/a.png?x=")(;', hasParallax: true })).toContain('background-image:url(/a.png?x=%22%29%28;)')
  })

  it('knows which addresses a page may load', () => {
    for (const address of ['https://example.com/a.png', 'HTTP://example.com', '/a.png', 'a.png', '//example.com/a.png', '?p=1:2']) expect(mediaAddress(address)).toBe(address)
    for (const address of ['', 'javascript:x', ' java\tscript:x', '\u0001javascript:x', 'data:image/png;base64,x', 'blob:x', 'mailto:a@example.com', 5, undefined]) expect(mediaAddress(address)).toBeUndefined()
  })

  it('knows which pictures may stand in their address, and where a picture may lead', () => {
    for (const address of [DATA, 'data:image/jpeg;base64,x', 'DATA:image/webp;base64,x', '/a.png']) expect(pictureAddress(address)).toBe(address)
    for (const address of ['data:image/svg+xml;base64,x', 'data:text/html;base64,x', 'data:image/png,x', 'data:,x', 'javascript:x', 5]) expect(pictureAddress(address)).toBeUndefined()
    for (const address of ['mailto:a@example.com', 'tel:+123', '/a', 'https://example.com']) expect(linkAddress(address)).toBe(address)
    for (const address of ['', DATA, 'javascript:x', undefined]) expect(linkAddress(address)).toBeUndefined()
  })

  it('keeps what a player says beside its settings when somebody changes one', () => {
    const block = only(wrap('audio', '', '<figure class="wp-block-audio"><audio controls loading="lazy" src="/a.mp3">no sound</audio></figure>'))
    const content = openBlock(typeOf('core/audio'), block)!
    expect(writeBlocks([closeBlock(typeOf('core/audio'), { ...content, values: { ...content.values, loop: true } }, block)]))
      .toMatch(/<audio (?=[^>]*loading="lazy")(?=[^>]*\bloop\b)[^>]*>no sound<\/audio>/)
  })

  it('puts the gradient of a cover on its layer, with the name as it is', () => {
    const parts = closeBlock(typeOf('core/cover'), { values: { gradient: 'accent1' }, fields: {}, children: [] }).parts.join('')
    expect(parts).toMatch(/<div class="wp-block-cover">.*<span [^>]*has-accent1-gradient-background/s)
  })

  it('writes the declarations of the block behind those of its settings', () => {
    const style = { spacing: { padding: { top: '1px' } }, border: { width: '1px' } }
    const write = (name: string, values: BlockContent['values']) => closeBlock(typeOf(`core/${name}`), { values: { ...values, style }, fields: {}, children: [] }).parts.join('')
    expect(write('media-text', { mediaPosition: 'right', mediaWidth: 30 })).toContain('style="border-width:1px;padding-top:1px;grid-template-columns:auto 30%"')
    expect(write('cover', { minHeight: 50, minHeightUnit: 'vh' })).toContain('style="border-width:1px;padding-top:1px;min-height:50vh"')
  })

  it('says something about the point of a picture only where a part is cut off', () => {
    const write = (values: BlockContent['values']) => closeBlock(typeOf('core/image'), { values: { url: U, focalPoint: { x: 0.25, y: 0.75 }, ...values }, fields: {}, children: [] })
    expect(write({}).attributes.focalPoint).toEqual({ x: 0.25, y: 0.75 })
    expect(write({}).parts.join('')).not.toContain('style')
    expect(write({ aspectRatio: '1', scale: 'cover' }).parts.join('')).toContain('style="aspect-ratio:1;object-fit:cover;object-position:25% 75%"')
  })

  it('keeps the size of a film that stands only in the markup', () => {
    const block = only(wrap('video', '', '<figure class="wp-block-video"><video controls src="/a.mp4" width="320" height="180"></video></figure>'))
    const content = openBlock(typeOf('core/video'), block)!
    const parts = closeBlock(typeOf('core/video'), { ...content, values: { ...content.values, loop: true } }, block).parts.join('')
    expect(parts).toMatch(/<video (?=[^>]*\bloop\b)(?=[^>]*width="320")[^>]*height="180"/)
  })

  it('does not open a film whose marker has another size than its markup', () => {
    expect(open(wrap('video', '{"width":320}', '<figure class="wp-block-video"><video controls src="/a.mp4" width="300"></video></figure>'))).toBeNull()
  })

  it('gives the settings that only the markup says', () => {
    const values = (content: string) => open(content)?.values
    expect(values(wrap('image', '{"id":1}', `<figure class="wp-block-image"><a href="/b" rel="nofollow"><img src="${U}" alt="x" title="t" class="wp-image-1"/></a></figure>`))).toEqual({ id: 1, url: U, alt: 'x', title: 't', href: '/b', rel: 'nofollow' })
    expect(values(wrap('video', '', '<figure class="wp-block-video"><video muted src="/a.mp4" playsinline></video></figure>'))).toEqual({ src: '/a.mp4', muted: true, playsInline: true, controls: false })
    expect(values(wrap('file', '{"href":"/a.pdf"}', '<div class="wp-block-file"><a id="n" href="/page">a</a><a href="/a.pdf" class="wp-block-file__button wp-element-button" download aria-describedby="n">Get</a></div>'))).toEqual({ href: '/a.pdf', fileId: 'n', textLinkHref: '/page' })
  })

  it('puts the wider half on the side of the picture', () => {
    const parts = closeBlock(typeOf('core/media-text'), { values: { mediaPosition: 'right', mediaWidth: 60 }, fields: {}, children: [] }).parts.join('')
    expect(parts).toContain('grid-template-columns:auto 60%')
    expect(parts.indexOf('__content')).toBeLessThan(parts.indexOf('<figure'))
  })

  it('has a drawing for every name, and for every one that WordPress knows', () => {
    expect(Object.keys(iconPictures)).toEqual(expect.arrayContaining(WORDPRESS_ICONS.map((name) => `core/${name}`)))
    expect(Object.keys(iconPictures).filter((name) => name.startsWith('core/'))).toHaveLength(WORDPRESS_ICONS.length)
    for (const [name, drawing] of Object.entries(iconPictures)) expect(`${name} ${drawing}`).toMatch(/^[a-z]+\/[a-z-]+ M[-\d., a-zA-Z]+$/)
  })
})
