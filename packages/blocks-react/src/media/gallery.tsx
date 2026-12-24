import type { Attributes, BlockContent } from '@openprim/blocks'
import { DropdownMenuItem, DropdownMenuSeparator, Switch } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { Fragment, type Node as DocumentNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import type { ComponentType, CSSProperties } from 'react'
import type { BlockDocument } from '../document/block-document'
import { isChildren } from '../document/names'
import { chosenBlocks } from '../editing/block-selection'
import { changeValues } from '../editing/commands'
import { focusText } from '../editing/focus'
import { change } from '../editing/history'
import { SettingsGroup, textAt, ToolButton, ToolMenu, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps, HostFile } from '../types'
import { Choice, Flag, leadTo, NumberSetting, RatioSetting, SizeSetting } from './fields'
import { addressIn, askFor, useHasChildren, useKnownFile, valuesAt, type Change, type Picked } from './files'
import { AddPictureIcon, GalleryIcon, OrderIcon } from './icons'
import { newPicture } from './image'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'
import { followBlock } from './uploads'

const NAME = 'core/gallery'
const MOST_COLUMNS = 8

/** The part of a block that holds others, with its place in the text. */
export function holderOf(document: DocumentNode, position: number): { readonly node: DocumentNode; readonly start: number } | null {
  let found: { readonly node: DocumentNode; readonly start: number } | null = null
  document.nodeAt(position)?.forEach((node, offset) => { if (isChildren(node)) found = { node, start: position + 1 + offset } })
  return found
}

/** Adds blocks behind the last one in a block. */
export function addInside(tr: Transaction, texts: BlockDocument, position: number, name: string, contents: readonly BlockContent[]): void {
  const holder = holderOf(tr.doc, position)
  const nodes = contents.flatMap((content) => texts.create(name, content, tr.doc.type.schema) ?? [])
  if (holder && nodes.length > 0) tr.insert(holder.start + 1 + holder.node.content.size, nodes)
}

/** What all pictures of a gallery have in common. */
function sharedBy(gallery: Attributes, { file }: Picked): Change {
  const linkTo = textAt(gallery, 'linkTo')
  const ratio = textAt(gallery, 'aspectRatio')
  const size = textAt(gallery, 'sizeSlug')
  return {
    ...(size ? { sizeSlug: size, url: addressIn(file, size) } : {}),
    ...(linkTo && linkTo !== 'none' ? leadTo(linkTo, file.url, file) : {}),
    ...(ratio && ratio !== 'auto' ? { aspectRatio: ratio, scale: 'cover' } : {}),
  }
}

export const galleryView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function GalleryView(view) {
  const { values, editor, content } = view
  const { texts } = useShell()
  const isEmpty = !useHasChildren(view)
  const columns = Number(textAt(values, 'columns'))
  const isGrid = textAt(values, 'layout', 'type') === 'grid'
  return (
    <figure
      className="blocks-gallery"
      data-empty={isEmpty || undefined}
      data-cropped={(!isGrid && values.imageCrop !== false) || undefined}
      data-grid={isGrid || undefined}
      style={columns > 0 ? { '--blocks-gallery-columns': columns } as CSSProperties : undefined}
    >
      <MediaSource
        view={view}
        name={NAME}
        words={words}
        title={words.addPictures}
        icon={GalleryIcon}
        isEmpty={isEmpty}
        isAdding
        multiple
        kinds={['image']}
        onPick={(picked, at) => change(editor, (tr) => {
          const gallery = valuesAt(editor, texts, at) ?? {}
          const contents = picked.map((one) => {
            const made = newPicture(one)
            const shared = Object.entries(sharedBy(gallery, one)).filter((entry): entry is [string, Attributes[string]] => entry[1] !== undefined)
            return { ...made, values: { ...made.values, ...Object.fromEntries(shared) } }
          })
          addInside(tr, texts, at, 'core/image', contents)
        })}
      />
      {content}
    </figure>
  )
}

/** Changes the gallery that is selected, and each of its pictures with it. */
function changeAll(tr: Transaction, start: number, gallery: Change, pictureChange: (values: Attributes, index: number) => Change | null): void {
  changeValues(tr, start, gallery)
  const holder = holderOf(tr.doc, start)
  holder?.node.forEach((node, offset, index) => {
    const values = node.attrs.values as Attributes | undefined
    const next = values && pictureChange(values, index)
    if (next) changeValues(tr, holder.start + 1 + offset, next)
  })
}

/** Asks the app about every picture of the gallery that is selected. `act` only runs when the gallery is still the same then. */
async function withFiles(editor: Editor, { host: { findFile }, signal: ending }: ReturnType<typeof useShell>, act: (tr: Transaction, start: number, files: readonly (HostFile | null)[]) => void): Promise<void> {
  const { start, nodes: [gallery] } = chosenBlocks(editor.state.selection)
  const pictures = holderOf(editor.state.doc, start)?.node.children ?? []
  const [signal, place] = [ending(), followBlock(editor, start)]
  const files = findFile
    ? await Promise.all(pictures.map((picture) => askFor(findFile, (picture.attrs.values as Attributes | undefined)?.id, signal)))
    : pictures.map(() => null)
  place.end()
  const { at } = place
  if (signal.aborted || at === null || !gallery || !editor.state.doc.nodeAt(at)?.eq(gallery)) return
  change(editor, (tr) => act(tr, at, files))
}

type Order = 'newest' | 'oldest' | 'first' | 'last'

/** The pictures in another order. Those that the app does not know go to the end, in the order they had. */
function sorted(pictures: readonly DocumentNode[], files: readonly (HostFile | null)[], order: Order): DocumentNode[] {
  const isByDate = order === 'newest' || order === 'oldest'
  const direction = order === 'newest' || order === 'last' ? -1 : 1
  const keyed = pictures.map((node, index) => ({ node, key: (isByDate ? files[index]?.date : files[index]?.name) ?? null }))
  return keyed.sort((one, other) => {
    if (one.key === null || other.key === null) return Number(one.key === null) - Number(other.key === null)
    return direction * (isByDate ? Date.parse(one.key) - Date.parse(other.key) : one.key.localeCompare(other.key, undefined, { numeric: true }))
  }).map(({ node }) => node)
}

export const galleryToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function GalleryToolbar({ values, setValues, editor, host }) {
  const shell = useShell()
  const order = (next: Order) => void withFiles(editor, shell, (tr, start, files) => {
    const holder = holderOf(tr.doc, start)
    if (!holder) return
    const nodes = sorted(holder.node.children, files, next)
    if (nodes.some((node, index) => node !== holder.node.child(index))) tr.replaceWith(holder.start + 1, holder.start + 1 + holder.node.content.size, Fragment.from(nodes))
    changeValues(tr, start, { randomOrder: undefined })
    shell.say(words.saidOrdered)
  })
  return (
    <>
      <ToolButton label={words.addPictures} icon={AddPictureIcon} onClick={() => openSource(editor, NAME)} />
      <ToolMenu label={words.order} icon={OrderIcon} afterwards={() => focusText(editor)}>
        {host.findFile ? (
          <>
            <DropdownMenuItem onSelect={() => order('newest')}>{words.orderNewest}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => order('oldest')}>{words.orderOldest}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => order('first')}>{words.orderByName}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => order('last')}>{words.orderByNameBack}</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem onSelect={() => setValues({ randomOrder: values.randomOrder === true ? undefined : true })}>
          {values.randomOrder === true ? words.orderFixed : words.orderRandom}
        </DropdownMenuItem>
      </ToolMenu>
    </>
  )
}

export const gallerySettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function GallerySettings({ values, setValues, editor }) {
  const shell = useShell()
  const { words: common } = shell
  const { start } = chosenBlocks(editor.state.selection)
  const first = holderOf(editor.state.doc, start)?.node.firstChild
  const file = useKnownFile((first?.attrs.values as Attributes | undefined)?.id)
  const isGrid = textAt(values, 'layout', 'type') === 'grid'
  const linkTo = textAt(values, 'linkTo') || 'none'
  return (
    <SettingsGroup title={words.gallery} isOpen>
      <Switch
        label={words.isGrid}
        hint={words.isGridHint}
        checked={isGrid}
        onCheckedChange={(isOn) => setValues({ layout: isOn ? { type: 'grid' } : undefined })}
      />
      {isGrid ? null : (
        <>
          <NumberSetting label={common.columns} hint={words.columnsHint} value={values.columns} least={1} most={MOST_COLUMNS} onChange={(columns) => setValues({ columns })} />
          <Flag name="imageCrop" label={words.crop} hint={words.cropHint} isUsual values={values} setValues={setValues} />
        </>
      )}
      <RatioSetting
        words={words}
        usual="auto"
        value={textAt(values, 'aspectRatio') || 'auto'}
        onChange={(aspectRatio) => change(editor, (tr) => changeAll(tr, start, { aspectRatio: aspectRatio === 'auto' ? undefined : aspectRatio }, () => (
          aspectRatio === 'auto' ? { aspectRatio: undefined, scale: undefined } : { aspectRatio, scale: 'cover' }
        )))}
      />
      <SizeSetting
        words={words}
        file={file}
        value={textAt(values, 'sizeSlug')}
        onChange={(sizeSlug) => void withFiles(editor, shell, (tr, at, files) => changeAll(tr, at, { sizeSlug }, (_, index) => {
          const found = files[index]
          return found ? { sizeSlug, url: addressIn(found, sizeSlug) } : null
        }))}
      />
      <Choice
        label={words.linkTo}
        value={linkTo}
        options={{ none: words.linkToNothing, media: words.linkToFile, ...(file?.page || linkTo === 'attachment' ? { attachment: words.linkToPage } : {}), lightbox: words.linkToLarge }}
        onChange={(next) => void withFiles(editor, shell, (tr, at, files) => changeAll(tr, at, { linkTo: next }, (picture, index) => leadTo(next, textAt(picture, 'url'), files[index] ?? null)))}
      />
    </SettingsGroup>
  )
}
