import type { Attributes, BlockType } from '@openprim/blocks'
import { describe, expect, it } from 'vitest'
import { presetsFor, presetStyles, shownSupports } from './shown'
import { changeAt } from './values'

const type = (...supports: BlockType['supports'][number][]): BlockType => ({
  name: 'core/x', group: 'text', defaults: {}, fields: [], supports, read: () => null, write: () => ({ attributes: {}, parts: [] }),
})

describe('shared settings on a block', () => {
  it('draws choices of the theme and own values', () => {
    const { styles, className } = shownSupports(type('color', 'spacing', 'typography', 'align'), {
      align: 'wide',
      textColor: 'red',
      style: { color: { background: '#fff' }, spacing: { padding: { top: 'var:preset|spacing|50', left: '2em' } }, typography: { lineHeight: 1.5 } },
    })
    expect(styles).toEqual({
      color: 'var(--wp--preset--color--red)', 'background-color': '#fff', 'padding-top': 'var(--wp--preset--spacing--50)', 'padding-left': '2em', 'line-height': '1.5',
    })
    expect(className).toBe('alignwide has-background')
  })

  it('counts a size without a unit in pixels', () => {
    expect(shownSupports(type('typography', 'dimensions'), { style: { typography: { fontSize: 18, fontWeight: 700 }, dimensions: { minHeight: 0 } } }).styles)
      .toEqual({ 'font-size': '18px', 'font-weight': '700', 'min-height': '0' })
  })

  it('puts the blocks of a stack at its top or bottom, and those of a row in their line', () => {
    const drawn = (layout: Attributes) => shownSupports(type('layout'), { layout: { type: 'flex', ...layout } }).styles
    expect(drawn({ orientation: 'vertical', verticalAlignment: 'bottom' })).toMatchObject({ '--blocks-align': 'flex-start', '--blocks-justify': 'flex-end' })
    expect(drawn({ orientation: 'vertical', verticalAlignment: 'space-between', justifyContent: 'right' })).toMatchObject({ '--blocks-align': 'flex-end', '--blocks-justify': 'space-between' })
    expect(drawn({ verticalAlignment: 'bottom', justifyContent: 'center' })).toMatchObject({ '--blocks-align': 'flex-end', '--blocks-justify': 'center' })
  })

  it('fills the lines of a grid when it says so', () => {
    const columnsOf = (layout: Attributes) => shownSupports(type('layout'), { layout: { type: 'grid', ...layout } }).styles['--blocks-columns']
    expect(columnsOf({})).toBe('repeat(auto-fill, minmax(min(12rem, 100%), 1fr))')
    expect(columnsOf({ autoFit: true, minimumColumnWidth: '9rem' })).toBe('repeat(auto-fit, minmax(min(9rem, 100%), 1fr))')
    expect(columnsOf({ autoFit: true, columnCount: 3 })).toBe('repeat(3, minmax(0, 1fr))')
  })

  it('draws only what the type supports', () => {
    expect(shownSupports(type('color'), { align: 'wide', className: 'x' }).className).toBe('')
  })

  it.each(['url(//example.com)', 'image-set("//example.com" 1x)', 'u\\72l(//example.com)', 'linear-gradient(red, blue), src("//example.com")'])('leaves out a value that would load something: %s', (gradient) => {
    expect(shownSupports(type('color'), { style: { color: { gradient } } })).toEqual({ className: '', styles: {} })
  })

  it('does not hang on a long value', () => {
    const start = performance.now()
    shownSupports(type('color'), { style: { color: { text: 'a'.repeat(300_000) } } })
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it('draws a gradient', () => {
    const gradient = 'linear-gradient(135deg,rgba(6,147,227,1) 0%,var(--wp--preset--color--red) 100%)'
    expect(shownSupports(type('color'), { style: { color: { gradient } } }).styles).toEqual({ 'background-image': gradient })
  })

  it('leaves out what would end the style, and classes of the page around it', () => {
    const { styles, className } = shownSupports(type('color', 'className'), { className: 'is-style-wide "bad" fixed', style: { color: { text: 'red;position:fixed' } } })
    expect(styles).toEqual({})
    expect(className).toBe('is-style-wide')
  })
})

describe('one setting', () => {
  it('changes in its place and leaves the others alone', () => {
    const values = { style: { color: { text: 'red' }, shadow: 'x' } }
    expect(changeAt(values, ['style', 'color', 'text'], 'blue')).toEqual({ style: { color: { text: 'blue' }, shadow: 'x' } })
    expect(changeAt(values, ['style', 'color', 'text'], undefined)).toEqual({ style: { shadow: 'x' } })
    expect(changeAt({ style: { shadow: 'x' } }, ['style', 'shadow'], undefined)).toEqual({ style: undefined })
  })
})

it('names the variables of the theme as the content does', () => {
  expect(presetStyles(presetsFor({ colors: [{ slug: 'sea', name: 'Sea', value: 'teal' }] }))).toMatchObject({
    '--wp--preset--color--sea': 'teal', '--wp--preset--spacing--50': '1.5rem',
  })
})
