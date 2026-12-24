import type { Attributes, Block } from '@openprim/blocks'

/* Blocks that any other one can go into. They are written here, so that a group does not load the groups that they are from. */

export const box = (name: string, attributes: Attributes, before: string, after: string, children: readonly Block[]): Block => (
  { name, attributes, parts: [`\n${before}`, ...children.flatMap((_, index) => (index > 0 ? ['\n\n', null] : [null])), `${after}\n`], children }
)

/** What a block becomes with a new one of these around it. */
export const INTO_BOXES = {
  'core/details': (block: Block): readonly Block[] => [box('core/details', {}, '<details class="wp-block-details"><summary></summary>', '</details>', [block])],
  'core/group': (block: Block): readonly Block[] => [box('core/group', { layout: { type: 'constrained' } }, '<div class="wp-block-group">', '</div>', [block])],
  /** Several blocks stand beside each other, all of them equally wide. */
  'core/columns': (block: Block, count = 1): readonly Block[] => {
    const width = `${Number((100 / count).toFixed(2))}%`
    return [box('core/columns', {}, '<div class="wp-block-columns">', '</div>', [
      box('core/column', { width }, `<div class="wp-block-column" style="flex-basis:${width}">`, '</div>', [block]),
    ])]
  },
}
