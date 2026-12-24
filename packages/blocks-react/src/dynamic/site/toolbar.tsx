import type { Attributes } from '@openprim/blocks'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@openprim/ui-primitives'
import type { ComponentType } from 'react'
import { focusText } from '../../editing/focus'
import { textAt, ToolButton, ToolMenu } from '../../parts'
import type { BlockPartProps } from '../../types'
import { GridIcon, LevelIcon, ListIcon } from './icons'
import type { SiteBlockTexts } from './texts'

type Part = (words: SiteBlockTexts) => ComponentType<BlockPartProps>

/** The level 0 is no heading. */
export const levelToolbar: Part = (words) => function LevelToolbar({ values, setValues, editor }) {
  const levels = Array.isArray(values.levelOptions) ? values.levelOptions.filter((level) => typeof level === 'number') : []
  return (
    <ToolMenu label={words.level} icon={LevelIcon} afterwards={() => focusText(editor)}>
      <DropdownMenuRadioGroup value={textAt(values, 'level')} onValueChange={(next) => setValues({ level: Number(next) })}>
        {levels.map((level) => <DropdownMenuRadioItem key={level} value={String(level)}>{level === 0 ? words.paragraph : words.headingOf(level)}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </ToolMenu>
  )
}

const listOrGrid = (isGrid: (values: Attributes) => boolean, list: Attributes, grid: Attributes): Part => (words) => function ListOrGrid({ values, setValues }) {
  const isNow = isGrid(values)
  return (
    <>
      <ToolButton label={words.list} icon={ListIcon} pressed={!isNow} onClick={() => setValues(list)} />
      <ToolButton label={words.grid} icon={GridIcon} pressed={isNow} onClick={() => setValues(grid)} />
    </>
  )
}

export const postsToolbar = listOrGrid(
  (values) => textAt(values, 'layout', 'type') === 'grid',
  { layout: { type: 'default' } },
  { layout: { type: 'grid', columnCount: 3 } },
)
export const feedToolbar = listOrGrid(({ blockLayout }) => blockLayout === 'grid', { blockLayout: 'list' }, { blockLayout: 'grid' })
