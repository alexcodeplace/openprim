import { closeBlock, type Attributes, type BlockContent } from '@openprim/blocks'
import { image, linkAddress, mediaAddress, pictureAddress } from '@openprim/blocks/media'
import { Switch } from '@openprim/ui-primitives'
import { useRef, useState, type ComponentType, type CSSProperties, type PointerEvent } from 'react'
import { chosenBlocks } from '../editing/block-selection'
import { hasWords } from '../editing/commands'
import { turn } from '../editor/actions'
import { asStyle, SettingsGroup, shownSupports, styleOf, textAt, TextSetting, ToolButton, useShell, withStyle } from '../parts'
import type { BlockPartProps, BlockViewProps, FileKind, HostFile } from '../types'
import { AltSetting, Choice, leadTo, LinkSettings, RatioSetting, SizeSetting } from './fields'
import { addressIn, asHtml, fillBlock, given, idOf, useKnownFile, type Change, type Picked } from './files'
import { CoverIcon, ImageIcon, ReplaceIcon } from './icons'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'

const NAME = 'core/image'

/** What a picture block says about a file. */
export function pictureOf({ file, from }: Picked): Change {
  if (from === 'address') return { url: file.url, id: undefined, alt: undefined, sizeSlug: 'large' }
  const sizeSlug = from === 'library' ? 'large' : 'full'
  return { url: addressIn(file, sizeSlug), id: idOf(file), alt: file.alt || undefined, sizeSlug }
}

/** A new picture block for a file. */
export const newPicture = (picked: Picked): BlockContent => ({
  values: given({ ...pictureOf(picked), ...(picked.from === 'address' ? {} : { linkDestination: 'none' }) }),
  fields: { caption: asHtml(picked.file.caption ?? '') },
  children: [],
})

export const fromImageFile = (file: HostFile, kind: FileKind): BlockContent | null => (
  kind === 'image' && mediaAddress(file.url) ? newPicture({ file, kind, from: 'upload' }) : null
)

/** The styles of a picture that the block itself has. */
export function pictureStyle(values: Attributes): CSSProperties {
  const [width, height] = [textAt(values, 'width'), textAt(values, 'height')]
  const [x, y] = [textAt(values, 'focalPoint', 'x'), textAt(values, 'focalPoint', 'y')]
  return {
    aspectRatio: textAt(values, 'aspectRatio') || undefined,
    objectFit: (textAt(values, 'scale') || undefined) as CSSProperties['objectFit'],
    objectPosition: x && y && textAt(values, 'aspectRatio') && textAt(values, 'scale') === 'cover' ? `${Number(x) * 100}% ${Number(y) * 100}%` : undefined,
    width: width || undefined,
    height: height || (width && 'auto') || undefined,
  }
}

const LEAST = 20

/** Pulls a picture wider or narrower. The settings do the same without a mouse. */
function WidthHandle({ picture, onPull, onDone }: { readonly picture: () => HTMLElement | null; onPull(width: number | null): void; onDone(width: number): void }) {
  const { dir } = useShell()
  const start = useRef<{ readonly x: number; readonly width: number } | null>(null)
  const widthAt = ({ clientX }: PointerEvent): number => {
    const { x, width } = start.current!
    return Math.max(LEAST, Math.round(width + (clientX - x) * (dir === 'rtl' ? -1 : 1)))
  }
  const end = () => {
    start.current = null
    onPull(null)
  }
  return (
    <span
      aria-hidden="true"
      className="blocks-width-handle"
      onPointerDown={(event) => {
        const width = picture()?.getBoundingClientRect().width
        if (width === undefined || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        start.current = { x: event.clientX, width }
      }}
      onPointerMove={(event) => { if (start.current) onPull(widthAt(event)) }}
      onPointerUp={(event) => {
        if (!start.current) return
        const width = widthAt(event)
        const isMoved = event.clientX !== start.current.x
        end()
        if (isMoved) onDone(width)
      }}
      onPointerCancel={end}
    />
  )
}

export const imageView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function ImageView(view) {
  const { values, setValues, editor, position, readOnly, selected, content } = view
  const { texts } = useShell()
  const [pulled, setPulled] = useState<number | null>(null)
  const picture = useRef<HTMLImageElement>(null)
  const url = pictureAddress(values.url)

  const pick = (picked: Picked | undefined, at: number) => {
    const node = editor.state.doc.nodeAt(at)
    if (!picked || !node) return
    const { file, from } = picked
    const { linkDestination = 'none' } = texts.valuesOf(node)
    // A link to the old file or its page leads to the new one. Without a page there is none.
    const leads = linkDestination === 'media' || linkDestination === 'attachment'
      ? leadTo(linkDestination, file.url, file) ?? leadTo('none', file.url, file)
      : from === 'address' ? {} : { linkDestination }
    // Words that somebody wrote under the picture stay.
    fillBlock(editor, texts, at, { ...pictureOf(picked), ...leads }, file.caption && !hasWords(node) ? { caption: asHtml(file.caption) } : {})
  }

  return (
    <figure className="blocks-figure" data-empty={url ? undefined : ''} data-rounded={/(?:^|\s)is-style-rounded(?:\s|$)/.test(textAt(values, 'className')) || undefined}>
      <MediaSource
        view={view}
        name={NAME}
        words={words}
        title={url ? words.replaceImage : words.chooseImage}
        icon={ImageIcon}
        isEmpty={!url}
        kinds={['image']}
        onPick={([picked], at) => pick(picked, at)}
        onReset={() => fillBlock(editor, texts, position(), { url: undefined, alt: undefined, id: undefined }, { caption: '' })}
      >
        {url ? (
          <span className="blocks-picture">
            <img
              ref={picture}
              src={url}
              alt={values.isDecorative === true ? words.decorativePicture : textAt(values, 'alt') || words.noAlt}
              draggable={false}
              style={{
                ...asStyle(shownSupports({ supports: ['border', 'shadow'] }, values).styles),
                ...pictureStyle(values),
                ...(pulled === null ? {} : { width: pulled, height: 'auto' }),
              }}
            />
            {selected && !readOnly ? (
              <WidthHandle picture={() => picture.current} onPull={setPulled} onDone={(width) => setValues({ width: `${width}px`, height: 'auto' })} />
            ) : null}
          </span>
        ) : null}
      </MediaSource>
      {content}
    </figure>
  )
}

export const imageToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function ImageToolbar({ values, editor }) {
  const shell = useShell()
  const hasPicture = pictureAddress(values.url) !== undefined
  return (
    <>
      <ToolButton label={hasPicture ? words.replaceImage : words.chooseImage} icon={ReplaceIcon} onClick={() => openSource(editor, NAME)} />
      {shell.texts.find('core/cover') && hasPicture ? (
        <ToolButton
          label={words.writeOnImage}
          icon={CoverIcon}
          onClick={() => {
            turn(editor, shell, 'core/cover')
            editor.view.focus()
          }}
        />
      ) : null}
    </>
  )
}

const ROUNDED = 'rounded'
const SIZE = /^\d+(?:\.\d+)?(?:[a-z]+|%)$/i
/** A width or a height. A number alone counts in pixels. */
const sizeFrom = (typed: string): string | undefined => (/^\d+(?:\.\d+)?$/.test(typed) ? `${typed}px` : SIZE.test(typed) ? typed : undefined)

export const imageSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function ImageSettings({ values, setValues, editor }) {
  const { texts, words: common } = useShell()
  const file = useKnownFile(values.id)
  const url = textAt(values, 'url')
  const [width, height] = [textAt(values, 'width'), textAt(values, 'height')].map((size) => (size === 'auto' ? '' : size)) as [string, string]
  const resize = (nextWidth: string | undefined, nextHeight: string | undefined) => (
    setValues({ width: nextWidth ?? (nextHeight ? 'auto' : undefined), height: nextHeight })
  )
  const isDecorative = values.isDecorative === true
  return (
    <>
      <SettingsGroup title={words.image} isOpen>
        {isDecorative ? null : <AltSetting words={words} name="alt" values={values} setValues={setValues} />}
        <Switch
          label={words.decorative}
          hint={words.decorativeHint}
          checked={isDecorative}
          onCheckedChange={(isOn) => {
            // Nobody hears about it, so nothing is said about it either.
            if (isOn) fillBlock(editor, texts, chosenBlocks(editor.state.selection).start, { isDecorative: true, linkDestination: undefined, href: undefined, linkTarget: undefined, rel: undefined, linkClass: undefined }, { caption: '' })
            else setValues({ isDecorative: undefined })
          }}
        />
        <SizeSetting words={words} file={file} value={textAt(values, 'sizeSlug')} onChange={(sizeSlug, address) => setValues({ sizeSlug, url: address })} />
        <TextSetting label={common.width} hint={common.sizeHint} value={width} onChange={(typed) => resize(sizeFrom(typed), height || undefined)} />
        <TextSetting label={common.height} hint={common.sizeHint} value={height} onChange={(typed) => resize(width || undefined, sizeFrom(typed))} />
        <RatioSetting
          words={words}
          usual=""
          value={textAt(values, 'aspectRatio')}
          onChange={(aspectRatio) => setValues(aspectRatio ? { aspectRatio, scale: textAt(values, 'scale') || 'cover' } : { aspectRatio: undefined, scale: undefined })}
        />
        {textAt(values, 'aspectRatio') ? (
          <Choice label={words.scale} value={textAt(values, 'scale') || 'cover'} options={{ cover: words.scaleCover, contain: words.scaleContain }} onChange={(scale) => setValues({ scale })} />
        ) : null}
        <Switch
          label={words.rounded}
          checked={styleOf(values) === ROUNDED}
          onCheckedChange={(isOn) => setValues(withStyle(values, isOn ? ROUNDED : ''))}
        />
        <TextSetting label={words.titleOfImage} hint={words.titleOfImageHint} value={textAt(values, 'title')} onChange={(title) => setValues({ title: title || undefined })} />
      </SettingsGroup>
      {url && !isDecorative ? (
        <SettingsGroup title={common.link}>
          <LinkSettings words={words} url={url} file={file} canEnlarge values={values} setValues={setValues} />
        </SettingsGroup>
      ) : null}
    </>
  )
}

const wordsIn = (caption: Element | null | undefined): string => caption?.innerHTML.replace(/[\t\n\r ]+/g, ' ').trim() ?? ''

/** Several pictures in one figure. */
export function fromPictures(element: Element): BlockContent | null {
  const pictures = element.localName === 'figure' ? [...element.querySelectorAll('img')] : []
  if (pictures.length < 2 || element.querySelector('table, pre, blockquote, video, audio, iframe')) return null
  const contents = pictures.map((picture) => {
    const own = picture.closest('figure')!
    return fromImage(own !== element && own.querySelectorAll('img').length === 1 ? own : picture)
  }).filter((content) => content !== null)
  if (contents.length === 0) return null
  const caption = [...element.children].find(({ localName }) => localName === 'figcaption')
  return { values: {}, fields: { caption: wordsIn(caption) }, children: contents.map((content) => closeBlock(image, content)) }
}

/** A picture from another page, with or without its figure. */
export function fromImage(element: Element): BlockContent | null {
  // Older pages have a picture alone in a paragraph.
  const isBox = element.localName === 'figure' || (/^(?:p|div|picture)$/.test(element.localName) && !/\S/.test(element.textContent ?? ''))
  const [picture, ...others] = element.localName === 'img' ? [element] : isBox ? [...element.querySelectorAll('img')] : []
  const url = mediaAddress(picture?.getAttribute('src') ?? undefined)
  if (!picture || !url || others.length > 0 || element.querySelector('table, pre, blockquote, video, audio, iframe')) return null
  const href = linkAddress(picture.closest('a')?.getAttribute('href') ?? undefined)
  return {
    values: given({ url, alt: picture.getAttribute('alt') || undefined, title: picture.getAttribute('title') || undefined, ...(href ? { href, linkDestination: 'custom' } : {}) }),
    fields: { caption: wordsIn(element.querySelector('figcaption')) },
    children: [],
  }
}
