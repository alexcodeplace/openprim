import type { BlockType } from '@openprim/blocks'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@openprim/ui-primitives'
import { AlignIcon, TextCenterIcon, TextLeftIcon, TextRightIcon } from '../editor/icons'
import { useShell } from '../editor/shell'
import { ToolMenu } from '../parts/tools'
import type { BlockPartProps } from '../types'
import { changeAt, textAt } from './values'

type Props = Pick<BlockPartProps, 'values' | 'setValues'> & { readonly type: BlockType; readonly afterwards: () => void }

/** Where a block stands beside the others, and where its words stand in it. */
export function AlignTools({ type, values, setValues, afterwards }: Props) {
  const { words } = useShell()
  const textPath = values.textAlign === undefined ? ['style', 'typography', 'textAlign'] : ['textAlign']
  const textAlign = textAt(values, ...textPath)
  const menu = (label: string, icon: typeof AlignIcon, value: string, options: Readonly<Record<string, string>>, onChange: (next: string) => void) => (
    <ToolMenu label={label} icon={icon} afterwards={afterwards}>
      <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
        {Object.entries(options).map(([key, title]) => <DropdownMenuRadioItem key={key} value={key}>{title}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </ToolMenu>
  )
  const places = { left: words.alignLeft, center: words.alignCenter, right: words.alignRight, wide: words.alignWide, full: words.alignFull }
  const offered = Object.entries(places).filter(([place]) => !type.alignments || type.alignments.some((one) => one === place))
  return (
    <>
      {type.supports.includes('align') ? menu(words.alignment, AlignIcon, textAt(values, 'align'), {
        '': words.alignNone, ...Object.fromEntries(offered),
      }, (next) => setValues({ align: next || undefined })) : null}
      {type.supports.includes('textAlign') ? menu(words.textAlignment, { center: TextCenterIcon, right: TextRightIcon }[textAlign] ?? TextLeftIcon, textAlign, {
        '': words.standard, left: words.textAlignLeft, center: words.textAlignCenter, right: words.textAlignRight,
      }, (next) => setValues(changeAt(values, textPath, next || undefined))) : null}
    </>
  )
}
