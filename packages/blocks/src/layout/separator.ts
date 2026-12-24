import { element, onlyElement, readClasses, readMarkup, type TagAttributes } from '../html/index.js'
import { cssValue, gradientName, presetName, readSupports, valueAt } from '../supports/index.js'
import { dress, olderSettings } from '../text/settings.js'
import type { Attributes, BlockType } from '../types.js'

const tagOf = ({ tagName }: Attributes): string => (tagName === 'div' ? 'div' : 'hr')

const alignments = ['center', 'wide', 'full'] as const

/** The settings that stand on the line as on every other block. */
const SHARED = { supports: ['align', 'anchor', 'className', 'spacing'], alignments } satisfies Pick<BlockType, 'supports' | 'alignments'>

/** The color of the line is that of its background, and of its text, too. Its own gradient is only in the marker. */
function own(values: Attributes): TagAttributes {
  const preset = presetName(values.backgroundColor)
  const color = cssValue(valueAt(values, 'style', 'color', 'background'))
  const gradient = gradientName(values.gradient)
  const isFilled = preset || color || gradient || cssValue(valueAt(values, 'style', 'color', 'gradient'))
  const classes = [
    'wp-block-separator',
    (preset || color) && 'has-text-color',
    preset && `has-${preset}-color`,
    `has-${values.opacity === 'css' ? 'css' : 'alpha-channel'}-opacity`,
    preset && `has-${preset}-background-color`,
    gradient && `has-${gradient}-gradient-background`,
    isFilled && 'has-background',
  ]
  return { class: classes.filter(Boolean).join(' '), style: color && `background-color:${color};color:${color}` }
}

export const separator: BlockType = {
  name: 'core/separator',
  group: 'layout',
  defaults: { opacity: 'alpha-channel', tagName: 'hr' },
  // The color of the line stands behind the shared ones.
  order: ['opacity', 'tagName', 'lock', 'metadata', 'align', 'className', 'style', 'backgroundColor', 'gradient', 'anchor'],
  fields: [],
  supports: ['align', 'anchor', 'className', 'color', 'spacing'],
  colors: ['background', 'gradient'],
  alignments,
  read(block) {
    const line = onlyElement(readMarkup(block.parts))
    return line && { values: readSupports(this.supports, block.attributes, line), fields: {}, children: [] }
  },
  readOlder(block) {
    const line = onlyElement(readMarkup(block.parts))
    if (!line || line.name !== tagOf(block.attributes) || line.nodes.length > 0) return null
    // Only the class says it when the marker is from before there was a setting for it.
    const isSeeThrough = readClasses(line.attributes.class).includes('has-css-opacity')
    const attributes = isSeeThrough ? { ...block.attributes, opacity: 'css' } : block.attributes
    const values = olderSettings(SHARED, attributes, line, own(attributes))
    return values && { values, fields: {}, children: [] }
  },
  write({ values }) {
    return { attributes: values, parts: [element(tagOf(values), dress(SHARED, values, own(values)))] }
  },
}
