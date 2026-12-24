import type { Attributes } from '@openprim/blocks'
import { mediaAddress, pictureAddress } from '@openprim/blocks/media'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@openprim/ui-primitives'
import { Extension } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { ComponentType, CSSProperties } from 'react'
import { childrenNodeName, isField, nodeName } from '../document/names'
import { focusText } from '../editing/focus'
import { change } from '../editing/history'
import { SettingsGroup, textAt, ToolButton, ToolMenu, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps } from '../types'
import { FeaturedButton } from './cover'
import { AltSetting, Flag, FocalSetting, LinkSettings, NumberSetting, SizeSetting } from './fields'
import { addressIn, fillBlock, idOf, useKnownFile, type Picked } from './files'
import { MediaLeftIcon, MediaRightIcon, MediaTextIcon, MiddleIcon, ReplaceIcon } from './icons'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'

const NAME = 'core/media-text'
const [LEAST, MOST, HALF] = [15, 85, 50]

const mediaOf = ({ file, kind, from }: Picked) => ({
  mediaUrl: kind === 'image' && from === 'library' ? addressIn(file, 'large') : file.url,
  mediaId: from === 'address' ? undefined : idOf(file),
  mediaAlt: kind === 'image' ? file.alt || undefined : undefined,
  mediaLink: from !== 'address' && mediaAddress(file.page) ? file.page : undefined,
  mediaType: kind === 'video' ? 'video' : 'image',
  mediaSizeSlug: undefined,
  // The link led to the old one.
  linkDestination: 'none',
  href: undefined,
  linkTarget: undefined,
  linkClass: undefined,
  rel: undefined,
  useFeaturedImage: undefined,
})

const shownAddress = ({ mediaUrl, mediaType }: Attributes): string | undefined => (mediaType === 'video' ? mediaAddress(mediaUrl) : pictureAddress(mediaUrl))

export const mediaTextView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function MediaTextView(view) {
  const { values, editor, position, content } = view
  const { texts } = useShell()
  const url = shownAddress(values)
  const width = typeof values.mediaWidth === 'number' ? values.mediaWidth : HALF
  const isRight = values.mediaPosition === 'right'
  const isFeatured = values.useFeaturedImage === true
  const [x, y] = [textAt(values, 'focalPoint', 'x') || '0.5', textAt(values, 'focalPoint', 'y') || '0.5']
  return (
    <div
      className="blocks-media-text"
      data-side={isRight ? 'right' : 'left'}
      data-place={textAt(values, 'verticalAlignment') || undefined}
      data-fill={values.imageFill === true || undefined}
      data-stacks={values.isStackedOnMobile !== false || undefined}
      style={{ '--blocks-media-columns': isRight ? `minmax(0, 1fr) ${width}%` : `${width}% minmax(0, 1fr)` } as CSSProperties}
    >
      <MediaSource
        view={view}
        name={NAME}
        words={words}
        title={url || isFeatured ? words.replaceMedia : words.chooseMedia}
        icon={MediaTextIcon}
        isEmpty={!url && !isFeatured}
        kinds={['image', 'video']}
        onPick={([picked], at) => { if (picked) fillBlock(editor, texts, at, mediaOf(picked)) }}
        onReset={() => fillBlock(editor, texts, position(), {
          mediaAlt: undefined, mediaId: undefined, mediaUrl: undefined, mediaLink: undefined, mediaType: undefined, useFeaturedImage: undefined, mediaSizeSlug: undefined,
          href: undefined, linkTarget: undefined, linkClass: undefined, rel: undefined, linkDestination: undefined,
        })}
        ways={(finish) => (
          <FeaturedButton
            words={words}
            onClick={() => finish(() => fillBlock(editor, texts, position(), {
              mediaAlt: undefined, mediaId: undefined, mediaUrl: undefined, mediaLink: undefined, mediaType: 'image', useFeaturedImage: true, imageFill: false,
            }))}
          />
        )}
      >
        {isFeatured && !url ? <p className="blocks-featured">{words.featuredHere}</p> : null}
        {url && values.mediaType === 'video' ? <video controls src={url} preload="metadata" aria-label={words.video} /> : null}
        {url && values.mediaType !== 'video' ? (
          <img src={url} alt={textAt(values, 'mediaAlt') || words.noAlt} draggable={false} style={values.imageFill === true ? { objectPosition: `${Number(x) * 100}% ${Number(y) * 100}%` } : undefined} />
        ) : null}
      </MediaSource>
      <div className="blocks-media-text-words">{content}</div>
    </div>
  )
}

export const mediaTextToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function MediaTextToolbar({ values, setValues, editor }) {
  const isRight = values.mediaPosition === 'right'
  const places = { '': words.besideNone, top: words.besideTop, center: words.besideMiddle, bottom: words.besideBottom }
  return (
    <>
      <ToolButton label={shownAddress(values) ? words.replaceMedia : words.chooseMedia} icon={ReplaceIcon} onClick={() => openSource(editor, NAME)} />
      <ToolButton label={words.mediaLeft} icon={MediaLeftIcon} pressed={!isRight} onClick={() => setValues({ mediaPosition: undefined })} />
      <ToolButton label={words.mediaRight} icon={MediaRightIcon} pressed={isRight} onClick={() => setValues({ mediaPosition: 'right' })} />
      <ToolMenu label={words.beside} icon={MiddleIcon} afterwards={() => focusText(editor)}>
        <DropdownMenuRadioGroup value={textAt(values, 'verticalAlignment')} onValueChange={(next) => setValues({ verticalAlignment: next || undefined })}>
          {Object.entries(places).map(([place, title]) => <DropdownMenuRadioItem key={place} value={place}>{title}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </ToolMenu>
    </>
  )
}

export const mediaTextSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function MediaTextSettings({ values, setValues }) {
  const { words: common } = useShell()
  const file = useKnownFile(values.mediaId)
  const part = { values, setValues }
  const url = shownAddress(values)
  const isPicture = url !== undefined && values.mediaType !== 'video'
  return (
    <>
      <SettingsGroup title={words.mediaText} isOpen>
        <NumberSetting label={words.mediaWidth} hint={words.mediaWidthHint} value={values.mediaWidth} least={LEAST} most={MOST} onChange={(mediaWidth) => setValues({ mediaWidth })} />
        <Flag name="isStackedOnMobile" label={words.stacks} hint={words.stacksHint} isUsual {...part} />
        {isPicture ? (
          <>
            <AltSetting words={words} name="mediaAlt" {...part} />
            <SizeSetting words={words} file={file} value={textAt(values, 'mediaSizeSlug')} onChange={(mediaSizeSlug, mediaUrl) => setValues({ mediaSizeSlug, mediaUrl })} />
            <Flag name="imageFill" label={words.fill} hint={words.fillHint} {...part} />
            {values.imageFill === true ? <FocalSetting words={words} {...part} /> : null}
          </>
        ) : null}
      </SettingsGroup>
      {isPicture ? (
        <SettingsGroup title={common.link}>
          <LinkSettings words={words} url={url} file={file ?? pageOnly(values, url)} canEnlarge={false} {...part} />
        </SettingsGroup>
      ) : null}
    </>
  )
}

/** The block itself remembers the page about its picture. */
const pageOnly = (values: Attributes, url: string) => (mediaAddress(values.mediaLink) ? { url, page: textAt(values, 'mediaLink') } : null)

/** Enter in an empty last paragraph makes one more, and does not leave the block as elsewhere: there is no place below to write in the half beside a picture. */
export const mediaTextKeys = Extension.create({
  name: 'mediaTextKeys',
  addKeyboardShortcuts() {
    const { editor } = this
    return {
      Enter: () => {
        const { selection } = editor.state
        const { $from } = selection
        const depth = $from.depth - 1
        if (!editor.isEditable || !(selection instanceof TextSelection) || !selection.empty || !isField($from.parent) || $from.parent.content.size > 0 || depth < 1) return false
        const [block, holder] = [$from.node(depth), $from.node(depth - 1)]
        if (block.type.name !== nodeName('core/paragraph') || holder.type.name !== childrenNodeName(NAME) || $from.index(depth - 1) < holder.childCount - 1) return false
        change(editor, (tr) => {
          const after = $from.after(depth)
          tr.insert(after, block.type.create({ values: {}, origin: null }, block.content))
          tr.setSelection(TextSelection.create(tr.doc, after + 2))
        })
        return true
      },
    }
  },
})
