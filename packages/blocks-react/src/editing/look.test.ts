import type { BlockType } from '@openprim/blocks'
import { describe, expect, it } from 'vitest'
import { lookFrom } from './look'

const typeWith = (...supports: BlockType['supports'][number][]) => ({ supports } as unknown as BlockType)

describe('lookFrom', () => {
  it('takes only what the block has a setting for', () => {
    const source = { dropCap: true, textColor: 'red', fontSize: 'large', style: { color: { background: 'blue' }, spacing: { padding: '1px' } } }
    expect(lookFrom(typeWith('color'), {}, source)).toEqual({ textColor: 'red', style: { color: { background: 'blue' } } })
  })

  it('takes away what the other one does not have, and leaves the rest', () => {
    const values = { textColor: 'red', className: 'mine', style: { color: { text: 'red' }, spacing: { padding: '1px' } } }
    expect(lookFrom(typeWith('color', 'typography'), values, {})).toEqual({ textColor: undefined, style: { spacing: { padding: '1px' } } })
  })

  it('knows the alignment of the text from its letters', () => {
    const source = { style: { typography: { textAlign: 'center', fontWeight: '700' } } }
    expect(lookFrom(typeWith('typography'), { style: { typography: { textAlign: 'left' } } }, source).style).toEqual({ typography: { fontWeight: '700', textAlign: 'left' } })
    expect(lookFrom(typeWith('textAlign'), {}, source).style).toEqual({ typography: { textAlign: 'center' } })
  })
})
