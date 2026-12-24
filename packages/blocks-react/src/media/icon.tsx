import { iconPictures } from '@openprim/blocks/media'
import { Dialog, DialogContent, DialogTitle } from '@openprim/ui-primitives'
import { useRef, useState, type ComponentType } from 'react'
import { backToText } from '../editing/focus'
import { SettingsGroup, textAt, ToolButton, useOneTabStop, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps } from '../types'
import { Choice, Flag } from './fields'
import { IconsIcon } from './icons'
import { openSource, useAsked } from './source'
import type { MediaBlockTexts } from './texts'

const NAME = 'core/icon'

const pathOf = (name: string): string | undefined => (Object.hasOwn(iconPictures, name) ? iconPictures[name] : undefined)

const Drawing = ({ path, transform }: { readonly path: string; readonly transform?: string | undefined }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform }}>
    <path d={path} />
  </svg>
)

function Pictures({ words, chosen, onChoose, onClose }: { readonly words: MediaBlockTexts; readonly chosen: string; onChoose(name: string): void; onClose(): void }) {
  const stop = useOneTabStop(onClose)
  return (
    <div {...stop} role="group" aria-label={words.chooseIcon} className="blocks-icon-grid">
      {Object.entries(iconPictures).map(([name, path]) => {
        const title = words.iconNames[name] ?? name
        return <button key={name} type="button" className="blocks-tool" aria-label={title} title={title} aria-pressed={name === chosen} onClick={() => onChoose(name)}><Drawing path={path} /></button>
      })}
    </div>
  )
}

export const iconView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function IconView({ values, setValues, editor, readOnly }) {
  const { dir } = useShell()
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useAsked(box, () => setOpen(true))
  const name = textAt(values, 'icon')
  const path = pathOf(name)
  const turns = [
    typeof values.rotation === 'number' && values.rotation !== 0 && `rotate(${values.rotation}deg)`,
    values.flipHorizontal === true && 'scaleX(-1)',
    values.flipVertical === true && 'scaleY(-1)',
  ].filter(Boolean).join(' ')
  return (
    <div ref={box} contentEditable={false} data-source={NAME} className="blocks-icon-block">
      {path ? <Drawing path={path} transform={turns || undefined} /> : null}
      {/* One that only the page can draw. */}
      {!path && name ? <span className="blocks-icon-name">{name}</span> : null}
      {!name && !readOnly ? <button type="button" className="blocks-text-button" onClick={() => setOpen(true)}>{words.chooseIcon}</button> : null}
      {isOpen ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent dir={dir} aria-describedby={undefined} className="blocks-dialog" onCloseAutoFocus={backToText(editor)}>
            <DialogTitle>{words.chooseIcon}</DialogTitle>
            <Pictures
              words={words}
              chosen={name}
              onChoose={(icon) => {
                setValues({ icon })
                setOpen(false)
              }}
              onClose={() => setOpen(false)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

export const iconToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function IconToolbar({ editor }) {
  return <ToolButton label={words.chooseIcon} icon={IconsIcon} onClick={() => openSource(editor, NAME)} />
}

const ROTATIONS = ['0', '90', '180', '270']

export const iconSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function IconSettings({ values, setValues }) {
  const part = { values, setValues }
  return (
    <SettingsGroup title={words.icon} isOpen>
      <Flag name="flipHorizontal" label={words.flipHorizontal} {...part} />
      <Flag name="flipVertical" label={words.flipVertical} {...part} />
      <Choice
        label={words.rotation}
        value={String(values.rotation ?? 0)}
        options={Object.fromEntries(ROTATIONS.map((angle) => [angle, `${angle}°`]))}
        onChange={(angle) => setValues({ rotation: angle === '0' ? undefined : Number(angle) })}
      />
    </SettingsGroup>
  )
}
