import { decodeHTML } from 'entities/decode'
import { element, onlyElement, onlyElements, readMarkup, tokenize } from '../html/index.js'
import { cssValue, markerValues, readSupports } from '../supports/index.js'
import type { Block, BlockContent, BlockType } from '../types.js'
import { areMediaAddresses, mediaAddress, olderContent, outerAttributes, styleOf, textIn, valuesFrom } from './shared.js'

/** What only the markup says. */
const MARKUP = ['fileId', 'textLinkHref', 'textLinkTarget']

/** The words of inline HTML. */
const wordsOf = (html: string): string => decodeHTML(tokenize(html).map((token) => (token.kind === 'text' ? token.source : '')).join(''))

function contentOf(type: BlockType, block: Block): BlockContent | null {
  const marker = markerValues(block.attributes, MARKUP)
  // The address of the file can stand in the marker alone.
  if (!areMediaAddresses(marker.href)) return null
  if (block.parts.join('').trim() === '') return { values: marker, fields: { fileName: '', downloadButtonText: '' }, children: [] }
  const box = onlyElement(readMarkup(block.parts))
  const inside = box?.name === 'div' ? onlyElements(box.nodes) : null
  if (!box || !inside) return null
  const links = inside.filter(({ name }) => name === 'a')
  const [name, ...otherNames] = links.filter(({ attributes }) => attributes.download === undefined)
  const [button, ...otherButtons] = links.filter(({ attributes }) => attributes.download !== undefined)
  if (otherNames.length > 0 || otherButtons.length > 0 || name?.inner === null || button?.inner === null) return null
  return {
    values: { ...readSupports(type.supports, marker, box), ...valuesFrom(name, { fileId: 'id', textLinkHref: 'href', textLinkTarget: 'target' }) },
    fields: { fileName: name?.inner ?? '', downloadButtonText: button?.inner ?? '' },
    children: [],
  }
}

export const file: BlockType = {
  name: 'core/file',
  group: 'media',
  defaults: { showDownloadButton: true, previewHeight: 600 },
  order: ['id', 'fileId', 'href', 'showDownloadButton', 'displayPreview', 'previewHeight'],
  fields: ['fileName', 'downloadButtonText'],
  supports: ['align', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
  colors: ['background', 'gradient', 'link'],
  read(block) {
    return contentOf(this, block)
  },
  readOlder(block) {
    const content = contentOf(this, block)
    // Older previews have a name with more words in it.
    return content && olderContent(this, block, content, (fact) => fact.startsWith('aria-label='))
  },
  write({ values, fields: { fileName = '', downloadButtonText = '' } }) {
    const attributes = markerValues(values, MARKUP)
    const href = mediaAddress(values.href)
    if (!href) return { attributes, parts: [] }
    const words = wordsOf(fileName)
    const id = textIn(values.fileId)
    const target = textIn(values.textLinkTarget)
    const preview = element('object', {
      class: 'wp-block-file__embed',
      data: href,
      type: 'application/pdf',
      style: styleOf({ width: '100%', height: cssValue(values.previewHeight) }),
      'aria-label': words || 'PDF embed',
    })
    const name = element('a', {
      id,
      href: values.textLinkHref === undefined ? href : mediaAddress(values.textLinkHref),
      target,
      rel: target && 'noreferrer noopener',
    }, fileName)
    const button = element('a', {
      href,
      class: 'wp-block-file__button wp-element-button',
      download: true,
      'aria-describedby': fileName ? id : undefined,
    }, downloadButtonText)
    const inside = (values.displayPreview === true ? preview : '') + (fileName ? name : '') + (values.showDownloadButton === false ? '' : button)
    return { attributes, parts: [element('div', outerAttributes(this, values, { class: 'wp-block-file' }), inside)] }
  },
}
