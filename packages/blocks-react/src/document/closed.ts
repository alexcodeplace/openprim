import type { Block } from '@openprim/blocks'
import type { Node as DocumentNode } from '@tiptap/pm/model'

/**
 * A closed block, as its node keeps it. It is a function, because ProseMirror walks through every object in a node that
 * it draws, and a block can hold thousands of others in each other.
 */
export const keepBlock = (block: Block) => (): Block => block

/** The block that a closed node keeps. */
export const closedBlock = (node: DocumentNode): Block => (node.attrs.block as ReturnType<typeof keepBlock>)()
