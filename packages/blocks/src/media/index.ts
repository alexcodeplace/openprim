import type { BlockType } from '../types.js'
import { audio } from './audio.js'
import { cover } from './cover.js'
import { file } from './file.js'
import { gallery } from './gallery.js'
import { icon } from './icon.js'
import { image } from './image.js'
import { mediaText } from './media-text.js'
import { playlistTrack } from './playlist-track.js'
import { playlist } from './playlist.js'
import { video } from './video.js'

export { iconPictures } from './icon-pictures.js'
export { linkAddress, mediaAddress, pictureAddress } from './shared.js'
export { audio, cover, file, gallery, icon, image, mediaText, playlist, playlistTrack, video }

export const mediaTypes: readonly BlockType[] = [image, gallery, audio, video, file, cover, mediaText, icon, playlist, playlistTrack]
