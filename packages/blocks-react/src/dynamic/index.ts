import type { EditorBlock } from '../types'
import { entryBlocks, type EntryBlockOptions, type EntryBlockTexts } from './entry'
import { siteBlocks, type SiteBlockTexts } from './site'

export type { BlockWords } from './entry'
export type DynamicBlockOptions = EntryBlockOptions

/** The words of the blocks for what the server fills. */
export type DynamicBlockTexts = SiteBlockTexts & EntryBlockTexts

/** The blocks for what the server fills. Give it your own words to change what they are called. */
export function dynamicBlocks(texts: Partial<DynamicBlockTexts> = {}, options: DynamicBlockOptions = {}): EditorBlock[] {
  return [
    ...siteBlocks(texts),
    ...entryBlocks(texts, options),
  ]
}
