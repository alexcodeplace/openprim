import type { BlockContent } from '@openprim/blocks'
import { mediaAddress, pictureAddress } from '@openprim/blocks/media'
import type { ComponentType } from 'react'
import { chosenBlocks } from '../editing/block-selection'
import { change } from '../editing/history'
import { setValues as setValuesAt } from '../editor/actions'
import { ColorSetting, SettingsGroup, textAt, TextSetting, ToolButton, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps } from '../types'
import { Choice, chosenSpot, FileSetting, Flag } from './fields'
import { endOfAddress, fillBlock, given, idOf, useHasChildren, type Change, type Picked } from './files'
import { addInside } from './gallery'
import { AddTrackIcon, PlaylistIcon, ReplaceIcon, TrackIcon } from './icons'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'

const LIST = 'core/playlist'
const TRACK = 'core/playlist-track'

/** What a track says about a file. The app knows who made it, and how long it is. */
const trackOf = ({ file, from }: Picked, words: MediaBlockTexts): Change => ({
  id: from === 'address' ? undefined : idOf(file),
  src: file.url,
  title: file.name ?? endOfAddress(file.url),
  artist: file.artist ?? (from === 'address' ? undefined : words.unknownArtist),
  album: file.album ?? (from === 'address' ? undefined : words.unknownAlbum),
  // WordPress writes these down for a file of the library, also when they are empty.
  ...(from === 'address' ? {} : { image: '', imageAlt: '' }),
  length: file.length,
})

export const newTrack = (picked: Picked, words: MediaBlockTexts): BlockContent => ({ values: given(trackOf(picked, words)), fields: {}, children: [] })

export const playlistView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function PlaylistView(view) {
  const { values, editor, content } = view
  const { texts } = useShell()
  const isEmpty = !useHasChildren(view)
  return (
    <figure
      className="blocks-playlist"
      data-empty={isEmpty || undefined}
      data-numbers={values.showNumbers !== false || undefined}
      data-no-artists={values.showArtists === false || undefined}
      data-no-lengths={values.showTrackLength === false || undefined}
      data-no-pictures={values.showImages === false || undefined}
    >
      <MediaSource
        view={view}
        name={LIST}
        words={words}
        title={words.addTracks}
        icon={PlaylistIcon}
        isEmpty={isEmpty}
        isAdding
        multiple
        kinds={['audio']}
        onPick={(picked, at) => change(editor, (tr) => addInside(tr, texts, at, TRACK, picked.map((one) => newTrack(one, words))))}
      />
      {content}
    </figure>
  )
}

export const playlistToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function PlaylistToolbar({ editor }) {
  return <ToolButton label={words.addTracks} icon={AddTrackIcon} onClick={() => openSource(editor, LIST)} />
}

export const playlistSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function PlaylistSettings({ values, setValues }) {
  const { presets } = useShell()
  const part = { values, setValues }
  const color = (name: 'waveformColor' | 'waveformBackgroundColor', label: string) => {
    const saved = textAt(values, name)
    // The block saves the color itself, and not its name in the theme.
    const known = presets.colors.find(({ value }) => value === saved)
    return (
      <ColorSetting
        label={label}
        presets={presets.colors}
        value={known ? { slug: known.slug, own: '' } : { slug: '', own: saved }}
        onChange={({ slug, own }) => setValues({ [name]: own || presets.colors.find((preset) => preset.slug === slug)?.value })}
      />
    )
  }
  return (
    <>
      <SettingsGroup title={words.playlist} isOpen>
        <Flag name="showTracklist" label={words.showTracks} hint={words.showTracksHint} isUsual {...part} />
        <Flag name="showArtists" label={words.showArtists} isUsual {...part} />
        <Flag name="showNumbers" label={words.showNumbers} isUsual {...part} />
        <Flag name="showTrackLength" label={words.showLengths} isUsual {...part} />
        <Flag name="showImages" label={words.showPictures} isUsual {...part} />
        <Flag name="showPlayButtonArtwork" label={words.showArtwork} {...part} />
        <Choice label={words.trackOrder} value={textAt(values, 'order') || 'asc'} options={{ asc: words.trackOrderUp, desc: words.trackOrderDown }} onChange={(order) => setValues({ order })} />
      </SettingsGroup>
      <SettingsGroup title={words.wave}>
        <Choice label={words.waveShape} value={textAt(values, 'waveformStyle') || 'bars'} options={words.waveShapes} onChange={(waveformStyle) => setValues({ waveformStyle })} />
        {color('waveformColor', words.waveColor)}
        {color('waveformBackgroundColor', words.waveBackground)}
      </SettingsGroup>
    </>
  )
}

export const trackView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function TrackView(view) {
  const { values, editor, selected } = view
  const { texts } = useShell()
  const src = mediaAddress(values.src)
  const picture = pictureAddress(values.image)
  const title = textAt(values, 'title') || (src ? endOfAddress(src) : '')
  const by = ['artist', 'album'].map((name) => textAt(values, name)).filter(Boolean).join(', ')
  return (
    <MediaSource
      view={view}
      name={TRACK}
      words={words}
      title={src ? words.replaceAudio : words.chooseAudio}
      icon={TrackIcon}
      isEmpty={!src}
      kinds={['audio']}
      onPick={([picked], at) => { if (picked) fillBlock(editor, texts, at, trackOf(picked, words)) }}
    >
      {src ? (
        <>
          <div className="blocks-track">
            {picture ? <img src={picture} alt={textAt(values, 'imageAlt') || words.noAlt} draggable={false} /> : null}
            <span className="blocks-track-title">{title}</span>
            {by ? <span className="blocks-track-artist">{by}</span> : null}
            {textAt(values, 'length') ? <span className="blocks-track-length">{textAt(values, 'length')}</span> : null}
          </div>
          {/* A player for each track of a long list would ask for each file. */}
          {selected ? <audio controls src={src} preload="none" aria-label={title} /> : null}
        </>
      ) : null}
    </MediaSource>
  )
}

export const trackToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function TrackToolbar({ values, editor }) {
  const hasFile = mediaAddress(values.src) !== undefined
  return <ToolButton label={hasFile ? words.replaceAudio : words.chooseAudio} icon={ReplaceIcon} onClick={() => openSource(editor, TRACK)} />
}

export const trackSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function TrackSettings({ values, setValues, editor }) {
  const { start } = chosenBlocks(editor.state.selection)
  const line = (name: string, label: string, hint?: string) => (
    <TextSetting key={`${start} ${name}`} label={label} {...(hint ? { hint } : {})} value={textAt(values, name)} onChange={(typed) => setValues({ [name]: typed || undefined })} />
  )
  return (
    <SettingsGroup title={words.track} isOpen>
      {line('title', words.trackTitle)}
      {line('artist', words.trackArtist)}
      {line('album', words.trackAlbum)}
      {line('length', words.trackLength, words.trackLengthHint)}
      <FileSetting
        words={words}
        label={words.trackPicture}
        spot={chosenSpot(editor, 'picture')}
        kind="image"
        value={textAt(values, 'image')}
        onChange={(picked, at) => setValuesAt(editor, at, { image: picked?.file.url ?? '', imageAlt: picked?.file.alt ?? '' })}
      />
      {textAt(values, 'image') ? line('imageAlt', words.alt, words.altHint) : null}
    </SettingsGroup>
  )
}
