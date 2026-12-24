import { openBlock, type Attributes, type Block, type BlockType } from '@openprim/blocks'
import { postComments, postCommentsCount, postCommentsLink, postContent, postExcerpt } from '@openprim/blocks/dynamic'
import { INTO_BOXES } from '../../editing/boxes'
import type { EditorBlock } from '../../types'
import { make, newComments } from './loops'

type Turns = NonNullable<EditorBlock['turnsInto']>

/** The settings that every one of these blocks has. */
const SHARED = ['anchor', 'className', 'metadata', 'lock', 'style', 'textColor', 'backgroundColor', 'gradient', 'fontSize', 'fontFamily', 'borderColor', 'shadow']

const looksOf = (type: BlockType, block: Block): Attributes => (
  Object.fromEntries(Object.entries(openBlock(type, block)?.values ?? {}).filter(([name]) => SHARED.includes(name)))
)

const to = (from: BlockType, type: BlockType): Turns => ({ [type.name]: (block) => [make(type, { values: looksOf(from, block) })] })

export const boxed: Turns = INTO_BOXES
export const excerptTurns: Turns = { ...to(postExcerpt, postContent), ...boxed }
export const contentTurns: Turns = { ...to(postContent, postExcerpt), ...boxed }
export const countTurns: Turns = { ...to(postCommentsCount, postCommentsLink), ...boxed }
export const linkTurns: Turns = { ...to(postCommentsLink, postCommentsCount), ...boxed }
export const oldCommentsTurns: Turns = { 'core/comments': (block) => [newComments(looksOf(postComments, block))], ...boxed }
