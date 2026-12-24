import type { Attributes, BlockType, Support } from '@openprim/blocks'
import type { CSSProperties } from 'react'
import type { BlockEditorPresets, Preset } from '../types'
import { asCss, textAt, valueAt } from './values'

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const CORNERS = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const
const dashed = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
const FUNCTIONS = /^(?:|var|calc|min|max|clamp|repeat|minmax|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|(?:repeating-)?(?:linear|radial|conic)-gradient)$/i
/** A value may not end the declaration it stands in, and may not load anything. */
const isSafe = (value: string) => !/[;{}<>\\]/.test(value) && (value.match(/[\w-]+\(?|\(/g) ?? []).every((word) => !word.endsWith('(') || FUNCTIONS.test(word.slice(0, -1)))

type Styles = Record<string, string>

/** A size without a unit counts in pixels, as WordPress reads it. */
function sizeAt(values: Attributes, ...path: string[]): string {
  const size = valueAt(values, path)
  return typeof size === 'number' && size !== 0 ? `${size}px` : asCss(textAt(values, ...path))
}

function sides(styles: Styles, name: 'padding' | 'margin', values: Attributes) {
  styles[name] = sizeAt(values, 'style', 'spacing', name)
  for (const side of SIDES) styles[`${name}-${side}`] = sizeAt(values, 'style', 'spacing', name, side)
}

function border(styles: Styles, values: Attributes) {
  for (const part of ['color', 'style', 'width'] as const) {
    styles[`border-${part}`] = sizeAt(values, 'style', 'border', part)
    for (const side of SIDES) styles[`border-${side}-${part}`] = sizeAt(values, 'style', 'border', side, part)
  }
  const slug = textAt(values, 'borderColor')
  if (slug) styles['border-color'] = `var(--wp--preset--color--${slug})`
  // A border needs a line to be seen.
  if ((styles['border-color'] || styles['border-width']) && !styles['border-style']) styles['border-style'] = 'solid'
  styles['border-radius'] = sizeAt(values, 'style', 'border', 'radius')
  for (const corner of CORNERS) styles[`border-${dashed(corner)}-radius`] = sizeAt(values, 'style', 'border', 'radius', corner)
}

const JUSTIFY: Record<string, string> = { left: 'flex-start', center: 'center', right: 'flex-end', 'space-between': 'space-between', stretch: 'stretch' }
const UPRIGHT: Record<string, string> = { top: 'flex-start', center: 'center', bottom: 'flex-end', 'space-between': 'space-between', stretch: 'stretch' }

/** The layout belongs to the element that holds the children. It takes these from the block around it. */
function layout(styles: Styles, classes: string[], values: Attributes) {
  const type = textAt(values, 'layout', 'type')
  if (type) classes.push(`is-layout-${type}`)
  const isBelow = textAt(values, 'layout', 'orientation') === 'vertical'
  const justify = JUSTIFY[textAt(values, 'layout', 'justifyContent')] ?? ''
  if (type === 'flex') {
    styles['--blocks-direction'] = isBelow ? 'column' : 'row'
    styles['--blocks-wrap'] = textAt(values, 'layout', 'flexWrap') || 'wrap'
    const place = UPRIGHT[textAt(values, 'layout', 'verticalAlignment')] ?? ''
    styles['--blocks-align'] = isBelow ? justify || 'flex-start' : place
    styles['--blocks-justify'] = isBelow ? place : justify
  }
  if (type === 'grid') {
    const count = Number(textAt(values, 'layout', 'columnCount'))
    const least = textAt(values, 'layout', 'minimumColumnWidth') || '12rem'
    const fill = valueAt(values, ['layout', 'autoFit']) === true ? 'auto-fit' : 'auto-fill'
    styles['--blocks-columns'] = count > 0 ? `repeat(${count}, minmax(0, 1fr))` : `repeat(${fill}, minmax(min(${least}, 100%), 1fr))`
  }
  styles['--blocks-content-size'] = textAt(values, 'layout', 'contentSize')
  styles['--blocks-wide-size'] = textAt(values, 'layout', 'wideSize')
}

/** How the shared settings of a block look: the classes of the saved content, and styles that need no theme. */
export function shownSupports({ supports }: Pick<BlockType, 'supports'>, values: Attributes): { readonly className: string; readonly styles: Readonly<Styles> } {
  const has = (support: Support) => supports.includes(support)
  const styles: Styles = {}
  const classes: string[] = []
  const color = (property: string, name: string, kind: string, ...path: string[]) => {
    const slug = textAt(values, name)
    styles[property] = slug ? `var(--wp--preset--${kind}--${slug})` : sizeAt(values, 'style', ...path)
  }

  if (has('align') && textAt(values, 'align')) classes.push(`align${textAt(values, 'align')}`)
  if (has('textAlign')) styles['text-align'] = textAt(values, 'style', 'typography', 'textAlign') || textAt(values, 'textAlign')
  // Another class can be one of the page around the editor, and lay the block over it.
  if (has('className')) classes.push(...textAt(values, 'className').split(/\s+/).filter((name) => /^(?:has|is|wp)-/.test(name)))
  if (has('color')) {
    color('color', 'textColor', 'color', 'color', 'text')
    color('background-color', 'backgroundColor', 'color', 'color', 'background')
    color('background-image', 'gradient', 'gradient', 'color', 'gradient')
    styles['--blocks-link-color'] = asCss(textAt(values, 'style', 'elements', 'link', 'color', 'text'))
    if ([styles['background-color'], styles['background-image']].some((value) => value && isSafe(value))) classes.push('has-background')
  }
  if (has('typography')) {
    color('font-size', 'fontSize', 'font-size', 'typography', 'fontSize')
    color('font-family', 'fontFamily', 'font-family', 'typography', 'fontFamily')
    styles['letter-spacing'] = sizeAt(values, 'style', 'typography', 'letterSpacing')
    for (const name of ['lineHeight', 'fontWeight', 'fontStyle', 'textDecoration', 'textTransform', 'writingMode']) {
      styles[dashed(name)] = asCss(textAt(values, 'style', 'typography', name))
    }
  }
  if (has('spacing')) {
    sides(styles, 'padding', values)
    sides(styles, 'margin', values)
    const gap = valueAt(values, ['style', 'spacing', 'blockGap'])
    styles['--blocks-gap'] = typeof gap === 'object' ? sizeAt(values, 'style', 'spacing', 'blockGap', 'top') : sizeAt(values, 'style', 'spacing', 'blockGap')
  }
  if (has('border')) border(styles, values)
  if (has('shadow')) styles['box-shadow'] = asCss(textAt(values, 'style', 'shadow'))
  if (has('dimensions')) {
    for (const name of ['height', 'minHeight', 'minWidth', 'width']) styles[dashed(name)] = sizeAt(values, 'style', 'dimensions', name)
    styles['aspect-ratio'] = textAt(values, 'style', 'dimensions', 'aspectRatio')
  }
  if (has('layout')) layout(styles, classes, values)
  const isShown = ([, value]: [string, string]) => value !== '' && isSafe(value)
  return {
    className: classes.filter((name) => /^[\w-]+$/.test(name)).join(' '),
    styles: Object.fromEntries(Object.entries(styles).filter(isShown)),
  }
}

/** Styles for React, which wants `fontSize` where CSS says `font-size`. */
export const asStyle = (styles: Readonly<Styles>): CSSProperties => (
  Object.fromEntries(Object.entries(styles).map(([name, value]) => [name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), value]))
)

/** Colors and sizes that WordPress has in every theme. */
const COLORS: readonly Preset[] = [
  { slug: 'black', name: 'Black', value: 'oklch(0 0 0)' },
  { slug: 'white', name: 'White', value: 'oklch(1 0 0)' },
]
const FONT_SIZES: readonly Preset[] = [
  { slug: 'small', name: 'Small', value: '13px' },
  { slug: 'medium', name: 'Medium', value: '20px' },
  { slug: 'large', name: 'Large', value: '36px' },
  { slug: 'x-large', name: 'Extra large', value: '42px' },
]
const SPACING: readonly Preset[] = ['0.44rem', '0.67rem', '1rem', '1.5rem', '2.25rem', '3.38rem', '5.06rem']
  .map((value, index) => ({ slug: String((index + 2) * 10), name: String(index + 1), value }))

export const presetsFor = (own: BlockEditorPresets = {}): Required<BlockEditorPresets> => ({
  colors: COLORS, gradients: [], fontSizes: FONT_SIZES, fontFamilies: [], spacing: SPACING, shadows: [], ...own,
})

/** The variables that the content refers to. */
export function presetStyles(presets: Required<BlockEditorPresets>): Readonly<Styles> {
  const kinds = { colors: 'color', gradients: 'gradient', fontSizes: 'font-size', fontFamilies: 'font-family', spacing: 'spacing', shadows: 'shadow' } as const
  return Object.fromEntries((Object.keys(kinds) as (keyof typeof kinds)[])
    .flatMap((name) => presets[name].map(({ slug, value }) => [`--wp--preset--${kinds[name]}--${slug}`, value])))
}
