import type { Attributes, BlockContent, Json } from '@openprim/blocks'
import { mediaAddress, pictureAddress } from '@openprim/blocks/media'
import { Button, Select, Switch } from '@openprim/ui-primitives'
import type { ComponentType } from 'react'
import { hasWords } from '../editing/commands'
import { setValues as setValuesAt } from '../editor/actions'
import { asStyle, SettingsGroup, shownSupports, textAt, TextSetting, ToolButton, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps, FileKind, HostFile } from '../types'
import { chosenSpot, FileSetting, Flag } from './fields'
import { asHtml, fillBlock, given, idOf, nameOf, valuesAt, type Picked } from './files'
import { AudioIcon, ReplaceIcon, VideoIcon } from './icons'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'

/* Sounds and films: both have one address, a player and a caption. */

type Kind = 'audio' | 'video'

const NAMES = { audio: 'core/audio', video: 'core/video' } as const

const sourceOf = ({ file }: Picked) => ({ src: file.url, id: idOf(file) })

export const fromSoundFile = (kind: Kind) => (file: HostFile, dropped: FileKind): BlockContent | null => (
  dropped === kind && mediaAddress(file.url) ? { values: given(sourceOf({ file, kind, from: 'upload' })), fields: { caption: asHtml(file.caption ?? '') }, children: [] } : null
)

/** The player of the browser. Nothing starts by itself here, whatever the block says. */
function Player({ kind, src, values, name }: { readonly kind: Kind; readonly src: string; readonly values: Attributes; readonly name: string }) {
  if (kind === 'audio') return <audio controls src={src} preload="metadata" aria-label={name} />
  const poster = pictureAddress(values.poster)
  const { width, height } = values
  const style = {
    ...asStyle(shownSupports({ supports: ['shadow'] }, values).styles),
    ...(typeof width === 'number' && typeof height === 'number' ? { aspectRatio: `${width} / ${height}` } : {}),
  }
  return <video controls src={src} preload="metadata" aria-label={name} style={style} {...(poster ? { poster } : {})} />
}

export const soundView = (words: MediaBlockTexts, kind: Kind): ComponentType<BlockViewProps> => function SoundView(view) {
  const { values, editor, position, content } = view
  const { texts } = useShell()
  const src = mediaAddress(values.src)
  const pick = (picked: Picked | undefined, at: number) => {
    const node = editor.state.doc.nodeAt(at)
    if (!picked || !node) return
    const { caption } = picked.file
    fillBlock(editor, texts, at, sourceOf(picked), caption && !hasWords(node) ? { caption: asHtml(caption) } : {})
  }
  return (
    <figure className="blocks-figure" data-empty={src ? undefined : ''}>
      <MediaSource
        view={view}
        name={NAMES[kind]}
        words={words}
        title={kind === 'audio' ? (src ? words.replaceAudio : words.chooseAudio) : src ? words.replaceVideo : words.chooseVideo}
        icon={kind === 'audio' ? AudioIcon : VideoIcon}
        isEmpty={!src}
        kinds={[kind]}
        onPick={([picked], at) => pick(picked, at)}
        onReset={() => fillBlock(editor, texts, position(), { src: undefined, id: undefined }, { caption: '' })}
      >
        {src ? <Player kind={kind} src={src} values={values} name={kind === 'audio' ? words.audio : words.video} /> : null}
      </MediaSource>
      {content}
    </figure>
  )
}

export const soundToolbar = (words: MediaBlockTexts, kind: Kind): ComponentType<BlockPartProps> => function SoundToolbar({ values, editor }) {
  const hasFile = mediaAddress(values.src) !== undefined
  const label = kind === 'audio' ? (hasFile ? words.replaceAudio : words.chooseAudio) : hasFile ? words.replaceVideo : words.chooseVideo
  return <ToolButton label={label} icon={ReplaceIcon} onClick={() => openSource(editor, NAMES[kind])} />
}

function PreloadSetting({ words, usual, values, setValues }: Pick<BlockPartProps, 'values' | 'setValues'> & { readonly words: MediaBlockTexts; readonly usual: string }) {
  const { words: common } = useShell()
  const options = [
    ...(usual === '' ? [{ value: '', label: common.standard }] : []),
    { value: 'metadata', label: words.preloadMetadata },
    { value: 'auto', label: words.preloadAuto },
    { value: 'none', label: words.preloadNone },
  ]
  return <Select label={words.preload} options={options} value={textAt(values, 'preload')} onValueChange={(next) => setValues({ preload: next === usual ? undefined : next })} />
}

export const audioSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function AudioSettings({ values, setValues }) {
  const part = { values, setValues }
  return (
    <SettingsGroup title={words.audio} isOpen>
      <Flag name="autoplay" label={words.autoplay} hint={words.autoplayHint} {...part} />
      <Flag name="loop" label={words.loop} {...part} />
      <PreloadSetting words={words} usual="" {...part} />
    </SettingsGroup>
  )
}

const isTrack = (value: Json): value is Attributes => typeof value === 'object' && value !== null && !Array.isArray(value)

const tracksOf = ({ tracks }: Attributes): Attributes[] => (Array.isArray(tracks) ? (tracks as readonly Json[]).filter(isTrack) : [])

/** Words in time with a film: a file for each language. */
function TrackSettings({ words, values, setValues, editor }: Pick<BlockPartProps, 'values' | 'setValues' | 'editor'> & { readonly words: MediaBlockTexts }) {
  const { texts } = useShell()
  const tracks = tracksOf(values)
  const save = (next: readonly Attributes[]) => setValues({ tracks: next.length > 0 ? next : undefined })
  const set = (index: number, change: { readonly [name: string]: Json | undefined }) => (
    save(tracks.map((track, at) => (at === index ? given({ ...track, ...change }) : track)))
  )
  const kinds = { subtitles: words.trackSubtitles, captions: words.trackCaptions, descriptions: words.trackDescriptions, chapters: words.trackChapters, metadata: words.trackMetadata }
  return (
    <SettingsGroup title={words.tracks}>
      {tracks.map((track, index) => {
        const language = 'srclang' in track ? 'srclang' : 'srcLang'
        const title = textAt(track, 'label') || words.trackNumber(index + 1)
        return (
          <div key={index} role="group" aria-label={title} className="blocks-setting">
            <span className="blocks-setting-label">{title}</span>
            <TextSetting label={words.trackLabel} hint={words.trackLabelHint} value={textAt(track, 'label')} onChange={(label) => set(index, { label: label || undefined })} />
            <TextSetting label={words.trackLanguage} hint={words.trackLanguageHint} value={textAt(track, language)} onChange={(next) => set(index, { [language]: next || undefined })} />
            <Select
              label={words.trackKind}
              value={textAt(track, 'kind') || 'subtitles'}
              options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
              onValueChange={(next) => set(index, { kind: next })}
            />
            <Switch label={words.trackDefault} checked={track.default === true} onCheckedChange={(isOn) => save(tracks.map((one, at) => (at === index ? { ...one, default: isOn } : isOn && one.default === true ? { ...one, default: false } : one)))} />
            <Button size="sm" onClick={() => save(tracks.filter((_, at) => at !== index))}>{words.takeTrackAway(title)}</Button>
          </div>
        )
      })}
      {/* Another one starts with its file, so that no half track is saved. */}
      <FileSetting
        key={tracks.length}
        words={words}
        label={words.addTrack}
        spot={chosenSpot(editor, 'track')}
        kind="file"
        value=""
        onChange={(picked, at) => {
          if (!picked) return
          // The same as WordPress fills in, also the language.
          const track = given({ src: picked.file.url, label: nameOf(picked.file), srcLang: 'en', kind: 'subtitles', default: false, id: idOf(picked.file) })
          setValuesAt(editor, at, { tracks: [...tracksOf(valuesAt(editor, texts, at) ?? {}), track] })
        }}
      />
    </SettingsGroup>
  )
}

export const videoSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function VideoSettings({ values, setValues, editor }) {
  const part = { values, setValues }
  return (
    <>
      <SettingsGroup title={words.video} isOpen>
        <Switch
          label={words.autoplay}
          hint={words.autoplayVideoHint}
          checked={values.autoplay === true}
          // Browsers only start a film by itself when it makes no sound.
          onCheckedChange={(isOn) => setValues(isOn ? { autoplay: true, muted: true, playsInline: true } : { autoplay: undefined })}
        />
        <Flag name="loop" label={words.loop} {...part} />
        <Flag name="muted" label={words.muted} {...part} />
        <Flag name="controls" label={words.controls} isUsual {...part} />
        <Flag name="playsInline" label={words.playsInline} hint={words.playsInlineHint} {...part} />
        <PreloadSetting words={words} usual="metadata" {...part} />
        <FileSetting words={words} label={words.poster} spot={chosenSpot(editor, 'poster')} kind="image" value={textAt(values, 'poster')} onChange={(picked, at) => setValuesAt(editor, at, { poster: picked?.file.url })} />
      </SettingsGroup>
      <TrackSettings words={words} editor={editor} {...part} />
    </>
  )
}

/** A player from another page, with or without its figure. */
export const fromPlayer = (kind: Kind) => (element: Element): BlockContent | null => {
  const isFigure = element.localName === 'figure'
  const [player, ...others] = element.localName === kind ? [element] : isFigure ? [...element.querySelectorAll(kind)] : []
  const src = mediaAddress(player?.getAttribute('src') ?? player?.querySelector('source')?.getAttribute('src') ?? undefined)
  if (!player || !src || others.length > 0 || element.querySelector('img, table, pre, blockquote')) return null
  const poster = mediaAddress(player.getAttribute('poster') ?? undefined)
  return {
    values: given({ src, ...(kind === 'video' ? { poster } : {}) }),
    fields: { caption: element.querySelector('figcaption')?.innerHTML.replace(/[\t\n\r ]+/g, ' ').trim() ?? '' },
    children: [],
  }
}
