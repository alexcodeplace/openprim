import type { BlockType } from '../../types.js'
import { markerBlock } from './marker-block.js'

/** How long somebody reads the post, or how many words it has. */
export const postTimeToRead: BlockType = markerBlock({
  name: 'core/post-time-to-read',
  defaults: { displayAsRange: true, displayMode: 'time', averageReadingSpeed: 189 },
  order: ['displayAsRange', 'displayMode', 'averageReadingSpeed'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow', 'dimensions'],
})
