import { describe, expect, it } from 'vitest'
import { contentsOf, gridOf } from './grid'

const td = (content: string, more: object = {}) => ({ content, tag: 'td', ...more })
const body = (...rows: object[][]) => ({ body: rows.map((cells) => ({ cells })) }) as unknown as Parameters<typeof gridOf>[0]
const shown = (values: Parameters<typeof gridOf>[0]) => gridOf(values)?.map(({ cells }) => cells.map(({ cell, left, colspan, rowspan }) => `${cell.content}@${left} ${colspan}x${rowspan}`).join(', '))

describe('gridOf', () => {
  it.each([
    ['rows of the same length', body([td('a'), td('b')], [td('c'), td('d')]), ['a@0 1x1, b@1 1x1', 'c@0 1x1, d@1 1x1']],
    ['a short row', body([td('a'), td('b')], [td('c')]), ['a@0 1x1, b@1 1x1', 'c@0 1x1, @1 1x1']],
    ['a cell over two rows', body([td('a', { rowspan: '2' }), td('b')], [td('c')]), ['a@0 1x2, b@1 1x1', 'c@1 1x1']],
    ['a cell that is longer than the table', body([td('a', { rowspan: '9' }), td('b')], [td('c')]), ['a@0 1x2, b@1 1x1', 'c@1 1x1']],
    ['a cell to the end', body([td('a', { rowspan: '0' }), td('b')], [td('c')], [td('d')]), ['a@0 1x3, b@1 1x1', 'c@1 1x1', 'd@1 1x1']],
    ['a cell that is wider than the table', body([td('a', { colspan: '100' })], [td('b'), td('c')]), ['a@0 2x1', 'b@0 1x1, c@1 1x1']],
    ['a cell that meets a longer one', body([td('a'), td('b', { rowspan: '2' })], [td('c', { colspan: '2' })]), ['a@0 1x1, b@1 1x2', 'c@0 1x1']],
    ['spans that are no numbers', body([td('a', { colspan: '-1', rowspan: 'x' })]), ['a@0 1x1']],
    ['a row without cells', body([]), ['@0 1x1']],
  ])('gives every cell a place in %s', (_, values, expected) => {
    expect(shown(values)).toEqual(expected)
  })

  it('ends a cell with its part of the table', () => {
    const values = { head: [{ cells: [{ content: 'x', tag: 'th', rowspan: '2' }] }], ...body([td('a')]) }
    expect(shown(values)).toEqual(['x@0 1x1', 'a@0 1x1'])
    expect(gridOf({ head: [{ cells: [] }], ...body([td('a')]) })?.[0]!.cells[0]).toMatchObject({ cell: { tag: 'th' }, isMissing: true })
  })

  it('ends a cell over many rows where a browser does', () => {
    const rows = Array.from({ length: 1500 }, (_, row) => (row === 0 ? [td('a', { rowspan: '1400' }), td('b')] : [td('c')]))
    expect(gridOf(body(...rows))?.[0]!.cells[0]!.rowspan).toBe(1400)
  })

  it.each([
    ['joined cells that ask for millions of places', Array.from({ length: 200 }, () => [td('a', { colspan: '1000', rowspan: '65534' })])],
    ['more columns than a browser joins', [Array.from({ length: 1001 }, () => td('a'))]],
    ['a long row over many short ones', [Array.from({ length: 1000 }, () => td('a')), ...Array.from({ length: 200 }, () => [td('b')])]],
  ])('does not open %s', (_, rows) => {
    expect(gridOf(body(...rows))).toBeNull()
    expect(contentsOf(body(...rows))).toEqual([])
  })
})

it('gives the contents by row and column', () => {
  expect(contentsOf(body([td('a', { colspan: '2' }), td('b')], [td('c')]))).toEqual([['a', '', 'b'], ['c', '', '']])
  expect(contentsOf({})).toEqual([])
})
