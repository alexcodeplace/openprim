import { openBlock, type Attributes, type Block } from '@openprim/blocks'
import { embed, html } from '@openprim/blocks/embed'
import { box, INTO_BOXES } from '../editing/boxes'
import type { EditorBlock } from '../types'
import { shapeIn } from './address'

/* What these blocks can become. The blocks of other groups are written here, so that this group does not load them. */

type Turns = NonNullable<EditorBlock['turnsInto']>

const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

const BOXES: Turns = {
  ...INTO_BOXES,
  // WordPress offers it for several blocks only.
  'core/quote': (block, count = 1) => (count > 1 ? [box('core/quote', {}, '<blockquote class="wp-block-quote">', '</blockquote>', [block])] : null),
}

export const embedTurns: Turns = {
  'core/paragraph': (block, count = 1) => {
    // And this one for one embed only.
    if (count > 1) return null
    const content = openBlock(embed, block)
    const url = content?.values.url
    const caption = content?.fields.caption
    if (!content || typeof url !== 'string' || !url) return null
    const link = `<a href="${escape(url).replaceAll('"', '&quot;')}">${escape(url)}</a>`
    const attributes: Attributes = shapeIn(content.values) ? { className: '' } : {}
    return [{
      name: 'core/paragraph',
      attributes,
      parts: [`\n<p>${link}${caption ? `<br>${caption}` : ''}</p>\n`],
      children: [],
    }]
  },
  ...BOXES,
}

export const htmlTurns: Turns = {
  'core/code': (block) => {
    const code = openBlock(html, block)?.values.content
    return [{
      name: 'core/code',
      attributes: {},
      parts: [`\n<pre class="wp-block-code"><code>${typeof code === 'string' ? escape(code) : ''}</code></pre>\n`],
      children: [],
    }]
  },
  ...BOXES,
}

export const shortcodeTurns = BOXES
