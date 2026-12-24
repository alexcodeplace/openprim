import type { Attributes, Block } from '@openprim/blocks'
import { mediaAddress, pictureAddress } from '@openprim/blocks/media'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, Switch } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import type { ComponentType } from 'react'
import type { BlockDocument } from '../document/block-document'
import { changeValues } from '../editing/commands'
import { focusText } from '../editing/focus'
import { serviceOf } from '../embed/services'
import { asStyle, ColorSetting, PresetSetting, SettingsGroup, shownSupports, textAt, TextSetting, ToolButton, ToolMenu, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps, Preset } from '../types'
import { asHex, colorOfPicture, isLight, readColor } from './colors'
import { AltSetting, Choice, Flag, FocalSetting, NumberSetting, SizeSetting } from './fields'
import { addressIn, fillBlock, idOf, useKnownFile, valuesAt, type Change, type Picked } from './files'
import { CoverIcon, FullHeightIcon, PlaceIcon, ReplaceIcon } from './icons'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'
import { followBlock } from './uploads'

const NAME = 'core/cover'

/** The first line in a new cover: large, and in the middle. */
export const largeLine = (html = ''): Block => ({
  name: 'core/paragraph',
  attributes: { style: { typography: { textAlign: 'center' } }, fontSize: 'large' },
  parts: [`\n<p class="has-text-align-center has-large-font-size">${html}</p>\n`],
  children: [],
})

const HALF = 50
/** A film from another site. Only the page shows it. */
const FOREIGN = 'embed-video'

/** Whether an address leads to the page of a film that a cover can show, as on YouTube. Such a site has pictures, too. */
function isFilmPage(address: string, { allowedVideoProviders: allowed }: Attributes): boolean {
  const service = serviceOf(address)
  return service !== undefined && Array.isArray(allowed) && allowed.includes(service.slug) && !/\.(?:jpe?g|png|gif|webp|avif)(?:[?#]|$)/i.test(address)
}

/** What a cover says about a picture or a film behind it. */
function backgroundOf({ file, kind, from }: Picked, values: Attributes): Change {
  const isForeign = from === 'address' && kind === 'image' && isFilmPage(file.url, values)
  const isFilm = kind === 'video' || isForeign
  return {
    url: isFilm ? file.url : from === 'library' ? addressIn(file, 'large') : file.url,
    id: from === 'address' ? undefined : idOf(file),
    alt: isFilm ? undefined : file.alt || undefined,
    sizeSlug: !isFilm && from === 'library' ? 'large' : undefined,
    backgroundType: isForeign ? FOREIGN : isFilm ? 'video' : undefined,
    poster: undefined,
    useFeaturedImage: undefined,
    ...(isFilm ? { hasParallax: undefined, isRepeated: undefined } : {}),
    // Nothing could be seen through a full color.
    ...(values.dimRatio === 100 || values.dimRatio === undefined ? { dimRatio: HALF } : {}),
  }
}

/** Gives the layer over a new picture the color of that picture, unless somebody chose one. It belongs to the step that brought the picture. */
async function colorLike(editor: Editor, texts: BlockDocument, position: number, url: string, signal: AbortSignal): Promise<void> {
  const place = followBlock(editor, position)
  const color = await colorOfPicture(url, signal)
  place.end()
  const { at } = place
  if (!color || at === null || signal.aborted) return
  const values = valuesAt(editor, texts, at)
  if (!values || values.url !== url || values.isUserOverlayColor === true || ['overlayColor', 'gradient', 'customGradient'].some((name) => textAt(values, name))) return
  const { tr } = editor.state
  if (changeValues(tr, at, { customOverlayColor: asHex(color), isUserOverlayColor: false, isDark: isLight(color) ? false : undefined })) {
    editor.view.dispatch(tr.setMeta('addToHistory', false))
  }
}

/** The layer over the picture. Its settings have other names than those of a background, but mean the same. */
const overlayStyles = (values: Attributes) => asStyle(shownSupports({ supports: ['color'] }, {
  backgroundColor: textAt(values, 'overlayColor'),
  gradient: textAt(values, 'gradient'),
  style: { color: { background: textAt(values, 'customOverlayColor'), gradient: textAt(values, 'customGradient') } },
}).styles)

/** The address of the picture or the film. */
const addressOf = ({ url, backgroundType }: Attributes): string | undefined => (backgroundType === 'image' ? pictureAddress(url) : mediaAddress(url))

function Background({ values, words }: { readonly values: Attributes; readonly words: MediaBlockTexts }) {
  const url = addressOf(values)
  const alt = textAt(values, 'alt') || words.noAlt
  const [x, y] = [textAt(values, 'focalPoint', 'x') || '0.5', textAt(values, 'focalPoint', 'y') || '0.5']
  const point = `${Number(x) * 100}% ${Number(y) * 100}%`
  const overlay = overlayStyles(values)
  const hasOverlay = Object.keys(overlay).length > 0
  return (
    <>
      {values.useFeaturedImage === true ? <span className="blocks-cover-note">{words.featuredHere}</span> : null}
      {values.backgroundType === FOREIGN ? <span className="blocks-cover-note">{words.filmFromElsewhere}</span> : null}
      {url && values.backgroundType === 'video' ? <video src={url} muted preload="metadata" aria-hidden="true" tabIndex={-1} style={{ objectPosition: point }} /> : null}
      {url && values.backgroundType === 'image' ? (
        values.isRepeated === true
          // The signs that would end the address stand in another form.
          ? <span role="img" aria-label={alt} className="blocks-cover-tiles" style={{ backgroundImage: `url("${url.replace(/["\\\s]/g, (sign) => encodeURIComponent(sign))}")`, backgroundPosition: point }} />
          : <img src={url} alt={alt} draggable={false} style={{ objectPosition: point }} />
      ) : null}
      <span
        aria-hidden="true"
        className="blocks-cover-overlay"
        data-plain={hasOverlay ? undefined : ''}
        style={{ ...overlay, opacity: (typeof values.dimRatio === 'number' ? values.dimRatio : 100) / 100 }}
      />
    </>
  )
}

const BACKGROUND = ['url', 'overlayColor', 'customOverlayColor', 'gradient', 'customGradient']

export const coverView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function CoverView(view) {
  const { values, editor, position, content } = view
  const { texts, presets, signal } = useShell()
  const isEmpty = values.useFeaturedImage !== true && !BACKGROUND.some((name) => textAt(values, name)) && values.isUserOverlayColor === undefined && values.dimRatio === 100
  const least = values.minHeight
  // Its words have a color of their own. The colors of the layer go to the layer.
  const { className, styles } = shownSupports({ supports: ['color'] }, Object.fromEntries(Object.entries(values).filter(([name]) => name !== 'gradient')))
  const pick = (picked: Picked | undefined, at: number) => {
    if (!picked) return
    const background = backgroundOf(picked, valuesAt(editor, texts, at) ?? {})
    fillBlock(editor, texts, at, background)
    if (background.backgroundType === undefined && typeof background.url === 'string') void colorLike(editor, texts, at, background.url, signal())
  }
  const choose = (preset: Preset) => fillBlock(editor, texts, position(), chosenColor({ slug: preset.slug, own: '' }, presets.colors))
  return (
    <div
      className="blocks-cover"
      data-light={values.isDark === false || undefined}
      data-place={/^(?:top|center|bottom) (?:left|center|right)$/.test(textAt(values, 'contentPosition')) ? textAt(values, 'contentPosition') : undefined}
      style={{ minBlockSize: typeof least === 'number' ? `${least}${textAt(values, 'minHeightUnit') || 'px'}` : undefined }}
    >
      <div contentEditable={false} className="blocks-cover-back"><Background values={values} words={words} /></div>
      <MediaSource
        view={view}
        name={NAME}
        words={words}
        title={isEmpty ? words.chooseBackground : words.replaceBackground}
        icon={CoverIcon}
        isEmpty={isEmpty}
        kinds={['image', 'video']}
        onPick={([picked], at) => pick(picked, at)}
        onReset={() => fillBlock(editor, texts, position(), {
          url: undefined, useFeaturedImage: undefined, id: undefined, hasParallax: undefined, isRepeated: undefined, backgroundType: undefined, isDark: false,
          sizeSlug: undefined, alt: undefined, poster: undefined,
        })}
        ways={(finish) => (
          <>
            <FeaturedButton
              words={words}
              onClick={() => finish(() => fillBlock(editor, texts, position(), {
                url: undefined, useFeaturedImage: true, id: undefined, backgroundType: undefined, sizeSlug: undefined, alt: undefined, poster: undefined,
                isDark: false, customOverlayColor: '#FFF', isUserOverlayColor: false,
                ...(values.dimRatio === 100 ? { dimRatio: HALF } : {}),
              }))}
            />
            {isEmpty ? (
              <span role="group" aria-label={words.onlyColor} className="blocks-swatches">
                {presets.colors.map((preset) => (
                  <button key={preset.slug} type="button" className="blocks-swatch" aria-label={preset.name} title={preset.name} style={{ background: preset.value }} onClick={() => finish(() => choose(preset))} />
                ))}
              </span>
            ) : null}
          </>
        )}
      />
      <div className={`blocks-cover-inside ${className}`} style={asStyle(styles)}>{content}</div>
    </div>
  )
}

/** The picture that belongs to the page or post, whatever that is later. */
export const FeaturedButton = ({ words, onClick }: { readonly words: MediaBlockTexts; onClick(): void }) => (
  <button type="button" className="blocks-text-button" onClick={onClick}>{words.useFeatured}</button>
)

/** A color of the layer that somebody chose, and with it whether the words on it are dark or light. */
function chosenColor({ slug, own }: { readonly slug: string; readonly own: string }, colors: readonly Preset[]): Change {
  const color = readColor(own || (colors.find((preset) => preset.slug === slug)?.value ?? ''))
  return {
    overlayColor: slug || undefined,
    customOverlayColor: own || undefined,
    gradient: undefined,
    customGradient: undefined,
    isUserOverlayColor: slug || own ? true : undefined,
    ...(color ? { isDark: isLight(color) ? false : undefined } : {}),
  }
}

const PLACES = ['top left', 'top center', 'top right', 'center left', 'center center', 'center right', 'bottom left', 'bottom center', 'bottom right'] as const
const FULL: Change = { minHeight: 100, minHeightUnit: 'vh' }

export const coverToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function CoverToolbar({ values, setValues, editor }) {
  const isFull = values.minHeight === 100 && values.minHeightUnit === 'vh'
  return (
    <>
      <ToolButton label={words.replaceBackground} icon={ReplaceIcon} onClick={() => openSource(editor, NAME)} />
      <ToolMenu label={words.contentPlace} icon={PlaceIcon} afterwards={() => focusText(editor)}>
        <DropdownMenuRadioGroup value={textAt(values, 'contentPosition') || 'center center'} onValueChange={(next) => setValues({ contentPosition: next === 'center center' ? undefined : next })}>
          {PLACES.map((place) => <DropdownMenuRadioItem key={place} value={place}>{words.places[place]}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </ToolMenu>
      <ToolButton label={words.fullHeight} icon={FullHeightIcon} pressed={isFull} onClick={() => setValues(isFull ? { minHeight: undefined, minHeightUnit: undefined } : FULL)} />
    </>
  )
}

const HEIGHT = /^(\d+(?:\.\d+)?)(px|em|rem|vw|vh|svh|lvh|dvh|%)?$/i

export const coverSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function CoverSettings({ values, setValues }) {
  const { words: common, presets } = useShell()
  const file = useKnownFile(values.id)
  const part = { values, setValues }
  const url = addressOf(values)
  const isPicture = url !== undefined && values.backgroundType === 'image'
  const tags = { div: words.tagNone, header: words.tagHeader, main: words.tagMain, section: words.tagSection, article: words.tagArticle, aside: words.tagAside, footer: words.tagFooter }
  const { minHeight } = values
  return (
    <>
      <SettingsGroup title={words.cover} isOpen>
        {isPicture ? (
          <>
            <AltSetting words={words} name="alt" {...part} />
            <SizeSetting words={words} file={file} value={textAt(values, 'sizeSlug')} onChange={(sizeSlug, address) => setValues({ sizeSlug, url: address })} />
            <Flag name="hasParallax" label={words.fixed} hint={words.fixedHint} {...part} />
            <Flag name="isRepeated" label={words.repeated} {...part} />
          </>
        ) : null}
        {(url && values.backgroundType !== FOREIGN) || values.useFeaturedImage === true ? <FocalSetting words={words} {...part} /> : null}
        <TextSetting
          label={common.minHeight}
          hint={common.sizeHint}
          value={typeof minHeight === 'number' ? `${minHeight}${textAt(values, 'minHeightUnit') || 'px'}` : ''}
          onChange={(typed) => {
            const [, size, unit] = HEIGHT.exec(typed) ?? []
            if (typed === '') setValues({ minHeight: undefined, minHeightUnit: undefined })
            else if (size !== undefined) setValues({ minHeight: Number(size), minHeightUnit: unit?.toLowerCase() ?? 'px' })
          }}
        />
        <Choice label={words.tag} value={textAt(values, 'tagName')} options={tags} onChange={(tagName) => setValues({ tagName: tagName === 'div' ? undefined : tagName })} />
      </SettingsGroup>
      <SettingsGroup title={words.overlay} isOpen>
        <ColorSetting
          label={words.overlayColor}
          presets={presets.colors}
          value={{ slug: textAt(values, 'overlayColor'), own: textAt(values, 'customOverlayColor') }}
          onChange={(next) => setValues(chosenColor(next, presets.colors))}
        />
        {presets.gradients.length > 0 ? (
          <PresetSetting
            label={common.gradient}
            presets={presets.gradients}
            value={{ slug: textAt(values, 'gradient'), own: textAt(values, 'customGradient') }}
            onChange={({ slug, own }) => setValues({ gradient: slug || undefined, customGradient: own || undefined, overlayColor: undefined, customOverlayColor: undefined })}
          />
        ) : null}
        <NumberSetting
          label={words.opacity}
          hint={words.opacityHint}
          value={values.dimRatio}
          least={0}
          most={100}
          onChange={(percent) => setValues({ dimRatio: percent === undefined ? undefined : Math.round(percent / 10) * 10 })}
        />
        <Switch label={words.darkWords} hint={words.darkWordsHint} checked={values.isDark === false} onCheckedChange={(isOn) => setValues({ isDark: isOn ? false : undefined })} />
      </SettingsGroup>
    </>
  )
}
