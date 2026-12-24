import { describe, expect, it } from 'vitest'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Attributes, type Block, type BlockContent } from '../../index.js'
import { paragraph } from '../../text/index.js'
import { entryTypes } from './index.js'

const types = [...entryTypes, paragraph]
const typeOf = (name: string | null) => types.find((type) => type.name === name)!
const only = (content: string): Block => readBlocks(content)[0]!
const open = (content: string): BlockContent | null => openBlock(typeOf(only(content).name), only(content))
const mark = (name: string, attributes = '') => `<!-- wp:${name}${attributes && ` ${attributes}`} /-->`
const wrap = (name: string, attributes: string, inside: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${inside}\n<!-- /wp:${name} -->`
const all = (...blocks: string[]) => blocks.join('\n\n')

/** Writes the block and everything in it from what was read, as if somebody had made it here. */
function again(block: Block): Block {
  const type = typeOf(block.name)
  const content = openBlock(type, block)
  if (!content) throw new Error(`${String(block.name)} did not open`)
  return closeBlock(type, { ...content, children: content.children.map(again) })
}

const newly = (content: string) => writeBlocks([again(only(content))])

const bound = (field: string) => `{"metadata":{"bindings":{"datetime":{"source":"core/post-data","args":{"field":"${field}"}}}}}`
const QUERY = '"perPage":3,"pages":0,"offset":0,"postType":"post","order":"desc","orderBy":"date","author":"","search":"","exclude":[],"sticky":"","inherit":false'
/** A loop with more in its `query`, as WordPress saves it. */
const filtered = (more: string, query = QUERY) => loop(`{"queryId":1,"query":{${query}${more}}}`, wrap('post-template', '', mark('post-title')))
const nobody = wrap('query-no-results', '', wrap('paragraph', '', '<p>None</p>'))
const pages = (kind: string, attributes = '') => wrap(`${kind}-pagination`, attributes, all(mark(`${kind}-pagination-previous`), mark(`${kind}-pagination-numbers`), mark(`${kind}-pagination-next`)))
const template = (attributes = '') => wrap('post-template', attributes, all(mark('post-title', '{"isLink":true}'), mark('post-date', bound('date')), mark('post-terms', '{"term":"category"}')))
const loop = (attributes: string, ...blocks: string[]) => wrap('query', attributes, `<div class="wp-block-query">${all(...blocks)}</div>`)
const terms = (attributes: string, tag = 'div') => wrap('terms-query', attributes, `<${tag} class="wp-block-terms-query">${wrap('term-template', '', mark('term-name'))}</${tag}>`)

const comment = wrap('comment-template', '', all(
  mark('comment-author-name', '{"fontSize":"small"}'), mark('comment-date', '{"fontSize":"small"}'), mark('comment-edit-link', '{"fontSize":"small"}'),
  mark('comment-content'), mark('comment-reply-link', '{"fontSize":"small"}'),
))

const SAVED: readonly (readonly [what: string, content: string])[] = [
  ['a title', mark('post-title')],
  ['a title that is a link', mark('post-title', '{"level":1,"isLink":true,"rel":"nofollow","linkTarget":"_blank"}')],
  ['an excerpt', mark('post-excerpt', '{"moreText":"Read \\u003cem\\u003eon\\u003c/em\\u003e","showMoreOnNewLine":false,"excerptLength":10}')],
  ['a picture', mark('post-featured-image', '{"aspectRatio":"1","width":"auto","height":"3px","overlayColor":"contrast","dimRatio":10}')],
  ['a fixed date', mark('post-date', '{"datetime":"2026-12-24T15:12:23.762Z","isLink":true}')],
  ['the date of the post', mark('post-date', bound('date'))],
  ['terms', mark('post-terms', '{"term":"post_tag","separator":" ","prefix":"in "}')],
  ['an author', mark('post-author', '{"textAlign":"center","showBio":true}')],
  ['the content', mark('post-content', '{"tagName":"main","layout":{"type":"constrained"}}')],
  ['a link to the post', mark('read-more', '{"content":"More \\u0026amp; more","linkTarget":"_blank"}')],
  ['an empty text that is written down', mark('read-more', '{"content":""}')],
  ['a link to the post before', mark('post-navigation-link', '{"type":"previous","label":"Before","showTitle":true,"arrow":"chevron"}')],
  ['the old comments', mark('post-comments')],
  ['a loop', loop(`{"queryId":1,"query":{${QUERY}}}`, template(), pages('query'), nobody, mark('query-total'))],
  ['a loop in another element', wrap('query', '{"tagName":"main","align":"wide","className":"x"}', `<main class="wp-block-query alignwide x">${template('{"layout":{"type":"grid","columnCount":3}}')}</main>`)],
  ['a loop with the posts of two authors', filtered('', QUERY.replace('"author":""', '"author":"2,3"'))],
  ['a loop with typed numbers', filtered('', QUERY.replace('"pages":0,"offset":0', '"pages":"4","offset":"2"'))],
  ['a loop with terms and without others', filtered(',"taxQuery":{"include":{"category":[3],"post_tag":[5]},"exclude":{"category":[4],"post_tag":[6]}}')],
  ['a loop with the pages below another one', filtered(',"parents":[462],"format":[]', QUERY.replace('"postType":"post"', '"postType":"page"'))],
  ['a loop without terms', filtered(',"taxQuery":{}')],
  ['which posts are shown', loop('', mark('query-total', '{"displayType":"range-display"}'))],
  ['a total of a kind that nobody knows', loop('', mark('query-total', '{"displayType":"mine"}'))],
  ['a color over a picture, without a strength', mark('post-featured-image', '{"customOverlayColor":"#112233"}')],
  ['a loop without anything', loop('')],
  ['a loop with an anchor', wrap('query', '{"anchor":"x"}', '<div class="wp-block-query" id="x"></div>')],
  ['pages in the middle', loop('', pages('query', '{"paginationArrow":"arrow","showLabel":false,"layout":{"type":"flex","justifyContent":"center"}}'))],
  ['a template without anything', loop('', mark('post-template'))],
  ['a loop over terms', terms('')],
  ['a loop over terms in another element', terms('{"tagName":"section"}', 'section')],
  ['comments', wrap('comments', '', `<div class="wp-block-comments">${all(mark('comments-title', '{"showPostTitle":false}'), comment, pages('comments'), mark('post-comments-form'))}</div>`)],
  ['comments in a color', wrap('comments', '{"textColor":"accent"}', '<div class="wp-block-comments has-accent-color has-text-color"></div>')],
  ['comments that the server draws as a whole', mark('comments', '{"legacy":true}')],
]

/** What older versions wrote, and how it is written after a change. */
const OLDER: readonly (readonly [what: string, content: string, today: string])[] = [
  ['a date that says nothing', mark('post-date'), mark('post-date', bound('date'))],
  ['the date of the last change', mark('post-date', '{"displayType":"modified","format":"Y"}'), mark('post-date', `{"format":"Y",${bound('modified').slice(1, -1)},"className":"wp-block-post-date__modified-date"}`)],
  ['the date of the last change without settings', mark('post-date', '{"displayType":"modified"}'), mark('post-date', `{${bound('modified').slice(1, -1)},"className":"wp-block-post-date__modified-date"}`)],
  ['the date of the post by its older name', mark('post-date', '{"displayType":"date"}'), mark('post-date', bound('date'))],
  [
    'the date of the last change with settings',
    mark('post-date', '{"displayType":"modified","format":"Y-m-d","isLink":true,"textAlign":"center","className":"mine"}'),
    mark('post-date', `{"format":"Y-m-d","isLink":true,${bound('modified').slice(1, -1)},"className":"mine wp-block-post-date__modified-date","style":{"typography":{"textAlign":"center"}}}`),
  ],
  ['a fixed date that is called the last change', mark('post-date', '{"displayType":"modified","datetime":"2026-12-24T15:12:23.762Z"}'), mark('post-date', '{"datetime":"2026-12-24T15:12:23.762Z"}')],
  ['a loop with lists of terms', filtered(',"categoryIds":[3],"tagIds":[5]'), filtered(',"taxQuery":{"include":{"category":[3],"post_tag":[5]}}')],
  ['a loop with empty lists of terms', filtered(',"categoryIds":[],"tagIds":[]'), filtered('')],
  ['a loop with terms that do not say what they are for', filtered(',"taxQuery":{"category":[3]}'), filtered(',"taxQuery":{"include":{"category":[3]}}')],
  ['the old alignment of a text', mark('post-title', '{"textAlign":"center","level":3}'), mark('post-title', '{"level":3,"style":{"typography":{"textAlign":"center"}}}')],
  ['a loop without its class', wrap('query', '', `<div>${template()}</div>`), loop('', template())],
  ['a loop in its marker alone', mark('query', '{"queryId":2}'), loop('{"queryId":2}')],
  ['comments in their marker alone', mark('comments'), wrap('comments', '', '<div class="wp-block-comments"></div>')],
]

describe('blocks for posts, loops and comments', () => {
  it('are all here, once', () => {
    const names = entryTypes.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toHaveLength(42)
  })

  it.each(entryTypes.map((type) => [type.name, type] as const))('%s opens without a setting, and keeps every setting it does not know', (name, type) => {
    const content = mark(name.replace('core/', ''), '{"metadata":{"name":"x"},"lock":{"move":true},"mine":[1,null]}')
    const block = only(content)
    const opened = openBlock(type, block)!
    expect(opened).not.toBeNull()
    expect(writeBlocks([closeBlock(type, opened, block)])).toBe(content)
    expect(again(block).attributes).toMatchObject({ metadata: { name: 'x' }, lock: { move: true }, mine: [1, null] })
  })

  it.each(entryTypes.map((type) => [type.name, type] as const))('%s does not write down what everybody knows', (_, type) => {
    const { attributes } = closeBlock(type, { values: type.defaults, fields: {}, children: [] })
    expect(attributes).toEqual({})
  })

  it.each(SAVED)('open %s, and write the same', (_, content) => {
    expect(newly(content)).toBe(content)
  })

  it.each(OLDER)('open %s, and write it in the way of today', (_, content, today) => {
    expect(newly(content)).toBe(today)
  })

  it.each([...SAVED, ...OLDER].map(([what, content]) => [what, content] as const))('do not touch %s when nothing changed', (_, content) => {
    const block = only(content)
    expect(writeBlocks([closeBlock(typeOf(block.name), open(content)!, block)])).toBe(content)
  })

  it.each([
    ['a title with something in it', wrap('post-title', '', '<h2>x</h2>')],
    ['a title with a block in it', wrap('post-title', '', wrap('paragraph', '', '<p>x</p>'))],
    ['a template with words between its blocks', wrap('post-template', '', `x${mark('post-title')}`)],
    ['a loop in another element than its marker says', wrap('query', '{"tagName":"main"}', '<div class="wp-block-query"></div>')],
    ['a loop with words next to its blocks', wrap('query', '', `<div class="wp-block-query">${template()}x</div>`)],
    ['an older loop with a title', wrap('query', '{"query":{"categoryIds":[3]}}', '<div class="wp-block-query" title="x"></div>')],
    ['a loop with a title', wrap('query', '', '<div class="wp-block-query" title="x"></div>')],
  ])('leave %s closed', (_, content) => {
    expect(open(content)).toBeNull()
  })

  it('do not become a script because their marker says so', () => {
    const inside = wrap('paragraph', '', '<p>alert(1)</p>')
    expect(newly(wrap('query', '{"tagName":"script"}', inside))).toBe(wrap('query', '{"tagName":"script"}', `<div class="wp-block-query">${inside}</div>`))
  })

  it('have the words of a label as a text, whatever is in them', () => {
    const content = mark('query-pagination-next', '{"label":"A \\u0026amp; \\u003cb\\u003e"}')
    const opened = open(content)!
    expect(opened.fields).toEqual({ label: 'A &amp;amp; &lt;b&gt;' })
    const type = typeOf('core/query-pagination-next')
    const close = (label: string): Attributes => closeBlock(type, { ...opened, fields: { label } }, only(content)).attributes
    expect(close('Older &amp; more')).toEqual({ label: 'Older & more' })
    expect(close('')).toEqual({})
  })

  it('are written in the way of today when somebody changes an older one', () => {
    const content = mark('post-date', '{"format":"Y"}')
    const opened = open(content)!
    expect(writeBlocks([closeBlock(typeOf('core/post-date'), { ...opened, values: { ...opened.values, isLink: true } }, only(content))]))
      .toBe(mark('post-date', `{"format":"Y","isLink":true,${bound('date').slice(1, -1)}}`))
  })

  it('leave a design alone when only the loop around it is from an older version', () => {
    const content = filtered(',"categoryIds":[3],"tagIds":[5]')
    const opened = open(content)!
    const template = only(content).children.find(({ name }) => name === 'core/post-template')
    expect(opened.children.find(({ name }) => name === 'core/post-template')).toEqual(template)
    expect(writeBlocks([closeBlock(typeOf('core/query'), { ...opened, values: { ...opened.values, align: 'wide' } }, only(content))]))
      .toBe(wrap('query', `{"queryId":1,"query":{${QUERY},"taxQuery":{"include":{"category":[3],"post_tag":[5]}}},"align":"wide"}`, `<div class="wp-block-query alignwide">${wrap('post-template', '', mark('post-title'))}</div>`))
  })

  it('have a new setting where WordPress writes it', () => {
    const content = mark('post-featured-image', '{"height":"3px","align":"wide"}')
    const opened = open(content)!
    expect(writeBlocks([closeBlock(typeOf('core/post-featured-image'), { ...opened, values: { ...opened.values, width: 'auto', isLink: true } }, only(content))]))
      .toBe(mark('post-featured-image', '{"isLink":true,"width":"auto","height":"3px","align":"wide"}'))
  })
})
