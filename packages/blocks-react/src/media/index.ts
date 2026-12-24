import { audio, cover, file, gallery, icon, image, mediaText, playlist, playlistTrack, video } from '@openprim/blocks/media'
import type { EditorBlock } from '../types'
import { coverSettings, coverToolbar, coverView, largeLine } from './cover'
import { fileKeys, fileSettings, fileToolbar, fileView, fromAnyFile } from './file'
import { gallerySettings, galleryToolbar, galleryView } from './gallery'
import { iconSettings, iconToolbar, iconView } from './icon'
import { AudioIcon, CoverIcon, FileIcon, GalleryIcon, IconsIcon, ImageIcon, MediaTextIcon, PlaylistIcon, TrackIcon, VideoIcon } from './icons'
import { fromImage, fromImageFile, fromPictures, imageSettings, imageToolbar, imageView } from './image'
import { mediaTextKeys, mediaTextSettings, mediaTextToolbar, mediaTextView } from './media-text'
import { playlistSettings, playlistToolbar, playlistView, trackSettings, trackToolbar, trackView } from './playlist'
import { audioSettings, fromPlayer, fromSoundFile, soundToolbar, soundView, videoSettings } from './sound'
import { englishTexts, type MediaBlockTexts } from './texts'
import { audioTurns, boxTurns, coverTurns, galleryTurns, imageTurns, line, mediaTextTurns, playlistTurns, videoTurns } from './turns'

export type { MediaBlockTexts } from './texts'

/** The blocks for pictures, films and files. `texts` has your own words for them. */
export function mediaBlocks(texts: Partial<MediaBlockTexts> = {}): EditorBlock[] {
  const words: MediaBlockTexts = { ...englishTexts, ...texts }
  const caption = { title: words.caption }
  return [
    {
      type: image,
      fields: { caption },
      choices: [{ key: 'image', title: words.image, hint: words.imageHint, words: words.imageWords, icon: ImageIcon }],
      styles: [{ name: 'rounded', title: words.rounded }],
      View: imageView(words),
      drawsItself: ['border', 'shadow'],
      Toolbar: imageToolbar(words),
      Settings: imageSettings(words),
      turnsInto: imageTurns(words),
      fromElement: fromImage,
      fromFile: fromImageFile,
    },
    {
      type: gallery,
      fields: { caption: { ...caption, last: true } },
      choices: [
        { key: 'gallery', title: words.gallery, hint: words.galleryHint, words: words.galleryWords, icon: GalleryIcon, values: { linkTo: 'none' } },
        { key: 'gallery-grid', title: words.galleryGrid, hint: words.galleryGridHint, words: words.galleryWords, icon: GalleryIcon, values: { linkTo: 'none', layout: { type: 'grid' } } },
      ],
      View: galleryView(words),
      Toolbar: galleryToolbar(words),
      Settings: gallerySettings(words),
      turnsInto: galleryTurns,
      fromElement: fromPictures,
    },
    {
      type: audio,
      fields: { caption },
      choices: [{ key: 'audio', title: words.audio, hint: words.audioHint, words: words.audioWords, icon: AudioIcon }],
      View: soundView(words, 'audio'),
      Toolbar: soundToolbar(words, 'audio'),
      Settings: audioSettings(words),
      turnsInto: audioTurns(words),
      fromElement: fromPlayer('audio'),
      fromFile: fromSoundFile('audio'),
    },
    {
      type: video,
      fields: { caption },
      choices: [{ key: 'video', title: words.video, hint: words.videoHint, words: words.videoWords, icon: VideoIcon }],
      View: soundView(words, 'video'),
      drawsItself: ['shadow'],
      Toolbar: soundToolbar(words, 'video'),
      Settings: videoSettings(words),
      turnsInto: videoTurns(words),
      fromElement: fromPlayer('video'),
      fromFile: fromSoundFile('video'),
    },
    {
      type: file,
      fields: { fileName: { title: words.fileName, noLinks: true }, downloadButtonText: { title: words.downloadButton, noLinks: true } },
      choices: [{ key: 'file', title: words.file, hint: words.fileHint, words: words.fileWords, icon: FileIcon }],
      View: fileView(words),
      Toolbar: fileToolbar(words),
      Settings: fileSettings(words),
      turnsInto: boxTurns,
      extensions: [fileKeys],
      fromFile: fromAnyFile(words),
    },
    {
      type: cover,
      choices: [{ key: 'cover', title: words.cover, hint: words.coverHint, words: words.coverWords, icon: CoverIcon, children: [largeLine()] }],
      View: coverView(words),
      // The colors go to the layer over the picture and to the words, not to the block around them.
      drawsItself: ['color'],
      Toolbar: coverToolbar(words),
      Settings: coverSettings(words),
      turnsInto: coverTurns,
    },
    {
      type: mediaText,
      choices: [{ key: 'media-text', title: words.mediaText, hint: words.mediaTextHint, words: words.mediaTextWords, icon: MediaTextIcon, children: [line('')] }],
      View: mediaTextView(words),
      Toolbar: mediaTextToolbar(words),
      Settings: mediaTextSettings(words),
      turnsInto: mediaTextTurns,
      extensions: [mediaTextKeys],
    },
    {
      type: icon,
      choices: [{ key: 'icon', title: words.icon, hint: words.iconHint, words: words.iconWords, icon: IconsIcon, values: { icon: 'core/info' } }],
      View: iconView(words),
      Toolbar: iconToolbar(words),
      Settings: iconSettings(words),
      turnsInto: boxTurns,
    },
    {
      type: playlist,
      fields: { caption: { ...caption, last: true } },
      choices: [{ key: 'playlist', title: words.playlist, hint: words.playlistHint, words: words.playlistWords, icon: PlaylistIcon }],
      View: playlistView(words),
      Toolbar: playlistToolbar(words),
      Settings: playlistSettings(words),
      turnsInto: playlistTurns,
    },
    {
      type: playlistTrack,
      choices: [{ key: 'playlist-track', title: words.track, hint: words.trackHint, icon: TrackIcon }],
      View: trackView(words),
      Toolbar: trackToolbar(words),
      Settings: trackSettings(words),
    },
  ]
}
