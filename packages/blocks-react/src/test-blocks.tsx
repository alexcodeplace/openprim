import type { Attributes, Block, BlockContent, BlockType } from '@openprim/blocks'
import { Node } from '@tiptap/core'
import type { BlockChoice, BlockNode, BlockViewProps, EditorBlock } from './types'

/* A few made-up blocks for the tests of the editor. They have names of WordPress, but know much less than the real ones. */

const Dot = () => <svg viewBox="0 0 8 8" aria-hidden="true" />
const choice = (key: string, title: string, more: Partial<BlockChoice> = {}): BlockChoice => ({ key, title, hint: `${title} for a test`, icon: Dot, ...more })

function element(tag: RegExp, block: Block): { tag: string; html: string } | null {
  const found = /^\s*<(\w+)[^>]*>([\s\S]*)<\/\1>\s*$/.exec(block.parts.join(''))
  return found && block.children.length === 0 && tag.test(found[1]!) ? { tag: found[1]!, html: found[2]! } : null
}

const base = { group: 'text', defaults: {}, supports: [] } as const

const paragraph: BlockType = {
  ...base,
  name: 'core/paragraph',
  fields: ['content'],
  supports: ['color', 'typography', 'anchor', 'className'],
  read: (block) => {
    const found = element(/^p$/, block)
    return found && { values: block.attributes, fields: { content: found.html }, children: [] }
  },
  write: ({ values, fields }) => ({ attributes: values, parts: [`\n<p>${fields.content}</p>\n`] }),
}

const heading: BlockType = {
  ...base,
  name: 'core/heading',
  defaults: { level: 2 },
  fields: ['content'],
  read: (block) => {
    const found = element(/^h[1-6]$/, block)
    return found && { values: { ...block.attributes, level: Number(found.tag[1]) }, fields: { content: found.html }, children: [] }
  },
  write: ({ values, fields }) => {
    const { level = 2, ...others } = values
    return { attributes: level === 2 ? others : { ...others, level }, parts: [`\n<h${String(level)}>${fields.content}</h${String(level)}>\n`] }
  },
}

const code: BlockType = {
  ...base,
  name: 'core/code',
  fields: ['content'],
  read: (block) => {
    const found = element(/^pre$/, block)
    return found && { values: block.attributes, fields: { content: found.html }, children: [] }
  },
  write: ({ values, fields }) => ({ attributes: values, parts: [`\n<pre>${fields.content}</pre>\n`] }),
}

const inside = (children: BlockContent['children']): (string | null)[] => children.flatMap((_, index) => (index > 0 ? ['\n\n', null] : [null]))

function container(name: string, tag: string, more: Partial<BlockType>): BlockType {
  return {
    ...base,
    group: 'layout',
    name,
    fields: [],
    children: 'any',
    read: (block) => (block.parts[0]?.trim() === `<${tag}>` || block.parts[0]?.trim() === `<${tag}></${tag}>`
      ? { values: block.attributes, fields: {}, children: block.children }
      : null),
    write: ({ values, children }) => ({
      attributes: values,
      parts: children.length > 0 ? [`\n<${tag}>`, ...inside(children), `</${tag}>\n`] : [`\n<${tag}></${tag}>\n`],
    }),
    ...more,
  }
}

const listItem: BlockType = {
  ...base,
  name: 'core/list-item',
  fields: ['content'],
  children: ['core/list'],
  parents: ['core/list'],
  read: (block) => {
    const found = /^\s*<li>([\s\S]*?)(<\/li>\s*)?$/.exec(block.parts[0] ?? '')
    return found && { values: block.attributes, fields: { content: found[1]! }, children: block.children }
  },
  write: ({ values, fields, children }) => ({
    attributes: values,
    parts: children.length > 0 ? [`\n<li>${fields.content}`, ...inside(children), '</li>\n'] : [`\n<li>${fields.content}</li>\n`],
  }),
}

const quote: BlockType = {
  ...base,
  name: 'core/quote',
  fields: ['citation'],
  children: 'any',
  read: (block) => {
    const last = block.parts.at(-1) ?? ''
    const by = /^(?:<cite>([\s\S]*)<\/cite>)?<\/blockquote>\s*$/.exec(last)
    return by && block.parts[0]?.trim() === '<blockquote>' ? { values: block.attributes, fields: { citation: by[1] ?? '' }, children: block.children } : null
  },
  write: ({ values, fields, children }) => ({
    attributes: values,
    parts: ['\n<blockquote>', ...inside(children), `${fields.citation ? `<cite>${fields.citation}</cite>` : ''}</blockquote>\n`],
  }),
}

const image: BlockType = {
  ...base,
  group: 'media',
  name: 'core/image',
  fields: ['caption'],
  read: (block) => {
    const found = /^\s*<figure><img src="([^"]*)"\/>(?:<figcaption>([\s\S]*)<\/figcaption>)?<\/figure>\s*$/.exec(block.parts.join(''))
    return found && { values: { ...block.attributes, url: found[1]! }, fields: { caption: found[2] ?? '' }, children: [] }
  },
  write: ({ values: { url = '', ...others }, fields }) => ({
    attributes: others,
    parts: [`\n<figure><img src="${String(url)}"/>${fields.caption ? `<figcaption>${fields.caption}</figcaption>` : ''}</figure>\n`],
  }),
}

function Image({ values, setValues, content }: BlockViewProps) {
  return (
    <figure>
      <img src={String(values.url ?? '')} alt="" />
      <button type="button" onClick={() => setValues({ url: '/other.png' })}>Another picture</button>
      {content}
    </figure>
  )
}

/** Its cells are nodes of its own, as in a table. */
const row: BlockType = {
  ...base,
  name: 'core/row',
  defaults: { cells: ['', ''] },
  fields: [],
  supports: ['color'],
  read: (block) => {
    const html = block.parts.join('').trim()
    return /^<tr>.*<\/tr>$/.test(html) ? { values: { ...block.attributes, cells: [...html.matchAll(/<td>(.*?)<\/td>/g)].map((found) => found[1]!) }, fields: {}, children: [] } : null
  },
  write: ({ values: { cells, ...others } }) => ({ attributes: others, parts: [`\n<tr>${(cells as string[]).map((cell) => `<td>${cell}</td>`).join('')}</tr>\n`] }),
}

const rowNode: BlockNode = {
  nodes: [
    Node.create({ name: 'row', content: 'cell+', renderHTML: () => ['div', 0] }),
    Node.create({ name: 'cell', content: 'inline*', renderHTML: () => ['div', { 'data-cell': '' }, 0] }),
  ],
  toContent: ({ values }, { schema, readInline }) => ((values.cells ?? ['', '']) as string[]).map((cell) => schema.nodes.cell!.create(null, readInline(cell))),
  fromNode: (node, { writeInline }) => ({ values: { ...(node.attrs.values as Attributes), cells: node.children.map(writeInline) }, fields: {}, children: [] }),
}

const text = { splits: true } as const

export const testBlocks = (): EditorBlock[] => [
  {
    type: paragraph,
    fields: { content: { title: 'Text', ...text } },
    element: () => 'p',
    choices: [choice('paragraph', 'Paragraph')],
    turnsInto: {
      'core/heading': ({ parts }) => [{ name: 'core/heading', attributes: {}, parts: [parts.join('').replaceAll('p>', 'h2>')], children: [] }],
      'core/list': ({ parts }) => [{
        name: 'core/list',
        attributes: {},
        parts: ['\n<ul>', null, '</ul>\n'],
        children: [{ name: 'core/list-item', attributes: {}, parts: [parts.join('').replaceAll('p>', 'li>')], children: [] }],
      }],
    },
  },
  {
    type: heading,
    fields: { content: { title: 'Heading', ...text } },
    element: ({ level = 2 }) => `h${String(level)}`,
    choices: [choice('heading', 'Heading', { words: 'title' }), choice('heading-3', 'Small heading', { values: { level: 3 } })],
    turnsInto: { 'core/paragraph': ({ parts }) => [{ name: 'core/paragraph', attributes: {}, parts: [parts.join('').replace(/h[1-6]>/g, 'p>')], children: [] }] },
    fromElement: (found) => (/^h[1-6]$/.test(found.localName) ? { values: { level: Number(found.localName[1]) }, fields: { content: found.innerHTML }, children: [] } : null),
  },
  { type: code, fields: { content: { title: 'Code', lines: true } }, element: () => 'pre', choices: [choice('code', 'Code')] },
  { type: container('core/group', 'div', { supports: ['color', 'spacing', 'layout'] }), choices: [choice('group', 'Group', { values: { layout: { type: 'constrained' } } })] },
  { type: container('core/list', 'ul', { group: 'text', children: ['core/list-item'] }), element: () => 'ul', choices: [choice('list', 'List')] },
  { type: listItem, fields: { content: { title: 'List item', ...text } }, element: () => 'li', choices: [choice('list-item', 'List item')] },
  { type: quote, fields: { citation: { title: 'Who said it', last: true } }, element: () => 'blockquote', choices: [choice('quote', 'Quote')] },
  {
    type: image,
    fields: { caption: { title: 'Caption' } },
    choices: [choice('image', 'Image')],
    needs: ['chooseFiles'],
    View: Image,
    fromFile: ({ url }, kind) => (kind === 'image' ? { values: { url }, fields: {}, children: [] } : null),
  },
  { type: row, node: rowNode, choices: [choice('row', 'Row')] },
  { type: { ...container('core/remark', 'aside', {}), ancestors: ['core/quote'] }, choices: [choice('remark', 'Remark')] },
]

/** The content of a paragraph, a heading and so on, as these blocks save it. */
export const saved = {
  paragraph: (html: string, attributes = '') => `<!-- wp:paragraph ${attributes && `${attributes} `}-->\n<p>${html}</p>\n<!-- /wp:paragraph -->`,
  heading: (html: string) => `<!-- wp:heading -->\n<h2>${html}</h2>\n<!-- /wp:heading -->`,
  group: (...children: string[]) => `<!-- wp:group -->\n<div>${children.join('\n\n')}</div>\n<!-- /wp:group -->`,
  list: (...children: string[]) => `<!-- wp:list -->\n<ul>${children.join('\n\n')}</ul>\n<!-- /wp:list -->`,
  item: (html: string, list = '') => `<!-- wp:list-item -->\n<li>${html}${list}</li>\n<!-- /wp:list-item -->`,
  quote: (by: string, ...children: string[]) => `<!-- wp:quote -->\n<blockquote>${children.join('\n\n')}${by && `<cite>${by}</cite>`}</blockquote>\n<!-- /wp:quote -->`,
  row: (cells: string[], attributes = '') => `<!-- wp:row ${attributes && `${attributes} `}-->\n<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>\n<!-- /wp:row -->`,
  code: (html: string) => `<!-- wp:code -->\n<pre>${html}</pre>\n<!-- /wp:code -->`,
  image: (url: string, caption = '') => `<!-- wp:image -->\n<figure><img src="${url}"/>${caption && `<figcaption>${caption}</figcaption>`}</figure>\n<!-- /wp:image -->`,
}
