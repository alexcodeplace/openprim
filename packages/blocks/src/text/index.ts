import type { BlockType } from '../types.js'
import { code } from './code.js'
import { details } from './details.js'
import { footnotes } from './footnotes.js'
import { heading } from './heading.js'
import { listItem } from './list-item.js'
import { list } from './list.js'
import { math } from './math.js'
import { paragraph } from './paragraph.js'
import { preformatted } from './preformatted.js'
import { pullquote } from './pullquote.js'
import { quote } from './quote.js'
import { verse } from './verse.js'

export { code, details, footnotes, heading, list, listItem, math, paragraph, preformatted, pullquote, quote, verse }

export const textTypes: readonly BlockType[] = [
  paragraph, heading, list, listItem, quote, pullquote, code, preformatted, verse, details, math, footnotes,
]
