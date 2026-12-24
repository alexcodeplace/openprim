import type { BlockType } from '../types.js'
import { entryTypes } from './entry/index.js'
import { siteTypes } from './site/index.js'

export * from './entry/index.js'
export * from './site/index.js'

export const dynamicTypes: readonly BlockType[] = [
  ...siteTypes,
  ...entryTypes,
]
