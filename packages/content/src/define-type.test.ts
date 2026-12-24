import { describe, expect, it } from 'vitest'
import { defineContentType, normalizeContentTypeDefinition } from './registry.js'
import { compileContentRoutes } from './routes.js'
import { slugFrom } from './slug.js'
import { defaultContentStatuses } from './status.js'

describe('a content type in its short form', () => {
  it('follows from the name and whether it is public', () => {
    const article = defineContentType({ key: 'article', name: 'Article', plural: 'Articles', public: true })
    expect(article).toMatchObject({
      key: 'article', origin: 'code', active: true, public: true, publiclyQueryable: true, excludeFromSearch: false, rewrite: { slug: 'article' },
      labels: { name: 'Articles', singularName: 'Article', editItem: 'Edit: Article' },
      capabilities: { create: 'article.create', editOwn: 'article.editOwn' },
      rest: { revisions: true, autosaves: true },
    })
    expect(new Set(Object.values(article.capabilities)).size).toBe(16)
    expect(compileContentRoutes([{ ...article, version: 1, revision: 1, canonicalHash: 'a' } as never]).canonical('article', ['first']).pathname).toBe('/article/first')

    const note = defineContentType({ key: 'note', name: 'Note', public: false })
    expect(note).toMatchObject({ publiclyQueryable: false, excludeFromSearch: true, showInNavMenus: false, rewrite: false, labels: { name: 'Note' } })
  })

  it('takes what you set yourself', () => {
    const type = defineContentType({
      key: 'event', name: 'Event', public: true, hierarchical: true, supports: ['title'], rewrite: { slug: 'events' }, statusKeys: ['draft'],
      labels: { addNew: 'Plan one' }, capabilities: { read: 'public.read' },
    })
    expect(type).toMatchObject({ hierarchical: true, supports: ['title'], rewrite: { slug: 'events' }, statusKeys: ['draft'], rest: { revisions: false, autosaves: false } })
    expect([type.labels.addNew, type.labels.name, type.capabilities.read, type.capabilities.create]).toEqual(['Plan one', 'Event', 'public.read', 'event.create'])
  })

  it('leaves a full definition as it is', () => {
    const { origin: _origin, ...full } = defineContentType({ key: 'article', name: 'Article', public: true })
    expect(defineContentType(full)).toEqual({ ...normalizeContentTypeDefinition(full), origin: 'code' })
  })
})

it('has the usual statuses', () => {
  const statuses = defaultContentStatuses()
  expect(statuses.map(({ key }) => key)).toEqual(['draft', 'scheduled', 'published', 'trashed'])
  expect(statuses.filter(({ published, internal }) => published && !internal).map(({ key }) => key)).toEqual(['published'])
})

it.each([
  ["What's new?", 'whats-new'], ['Crème brûlée & co', 'creme-brulee-co'], ['שולחן עץ', 'שולחן-עץ'], ['  --Hello,  World!--  ', 'hello-world'], ['!?', ''], ['snake_case', 'snake-case'],
])('makes an address name from %s', (title, slug) => { expect(slugFrom(title)).toBe(slug) })

it('keeps an address name short', () => {
  expect(slugFrom(`${'a'.repeat(79)} word`)).toBe('a'.repeat(79))
  expect(slugFrom('one two', 5)).toBe('one-t')
})
