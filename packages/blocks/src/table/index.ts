import type { BlockType } from '../types.js'
import { button } from './button.js'
import { buttons } from './buttons.js'
import { table } from './table.js'

export { isButtonAddress } from './address.js'
export { tableRows, type TableCell, type TablePart, type TableRow, type TableRows } from './table.js'
export { button, buttons, table }

export const tableTypes: readonly BlockType[] = [table, buttons, button]
