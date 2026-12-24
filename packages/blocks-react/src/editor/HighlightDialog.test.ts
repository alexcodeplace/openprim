import { expect, it } from 'vitest'
import { readHighlight, writeHighlight } from './HighlightDialog'

it.each([
  [{ style: 'background-color:rgba(0, 0, 0, 0)', class: 'has-inline-color has-red-color' }, { text: { slug: 'red', own: '' }, background: { slug: '', own: '' } }],
  [{ class: 'has-pale-pink-background-color has-inline-color' }, { text: { slug: '', own: '' }, background: { slug: 'pale-pink', own: '' } }],
  [{ style: 'background-color:#ff0000;color:#00ff00', class: 'has-inline-color' }, { text: { slug: '', own: '#00ff00' }, background: { slug: '', own: '#ff0000' } }],
])('reads and writes the colors of a highlight', (attributes, colors) => {
  expect(readHighlight(attributes)).toEqual(colors)
  expect(writeHighlight(colors)).toEqual(attributes)
})
