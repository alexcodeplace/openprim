import type { Node as DocumentNode } from '@tiptap/pm/model'

/* A name in a ProseMirror schema is one word of letters, digits and "_". So the name of a block gets another form there. */

const word = (name: string): string => name.replace(/[^A-Za-z0-9]/g, (sign) => (sign === '/' ? '__' : sign === '-' ? '_' : `_${sign.charCodeAt(0)}_`))

export const BLOCK_GROUP = 'blocks'
/** Blocks that belong into certain others, such as an item into a list. */
export const GUEST_GROUP = 'guestBlocks'
export const CLOSED = 'closedBlock'
export const LINE_BREAK = 'lineBreak'
export const PIECE = 'keptPiece'

export const nodeName = (block: string): string => `block_${word(block)}`
export const fieldNodeName = (block: string, field: string): string => `field_${word(block)}_${word(field)}`
export const childrenNodeName = (block: string): string => `children_${word(block)}`

export const isBlock = (node: DocumentNode): boolean => node.type.name.startsWith('block_') || node.type.name === CLOSED
export const isField = (node: DocumentNode): boolean => node.type.name.startsWith('field_')
export const isChildren = (node: DocumentNode): boolean => node.type.name.startsWith('children_')
/** Whether blocks stand in it, one after the other. */
export const holdsBlocks = (node: DocumentNode): boolean => node.type.name === 'doc' || isChildren(node)
