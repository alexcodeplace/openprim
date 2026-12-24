import type { FileKind } from '../types'

/** The words of the blocks for media. */
export interface MediaBlockTexts {
  /* Finding a file */
  upload: string
  stopUpload: string
  uploading(names: string): string
  uploadStopped: string
  uploadFailed: string
  wrongFile: string
  fromLibrary: string
  fromLibraryOf(kind: FileKind): string
  libraryFailed: string
  fromAddress: string
  address: string
  addressError: string
  linkError: string
  dropFile: string
  dropFiles: string
  takeAway: string
  useFeatured: string
  featuredHere: string

  /* Image */
  image: string
  imageHint: string
  imageWords: string
  caption: string
  chooseImage: string
  replaceImage: string
  writeOnImage: string
  alt: string
  altHint: string
  noAlt: string
  decorativePicture: string
  decorative: string
  decorativeHint: string
  size: string
  original: string
  ratio(ratio: string): string
  scale: string
  scaleCover: string
  scaleContain: string
  rounded: string
  titleOfImage: string
  titleOfImageHint: string
  linkTo: string
  linkToNothing: string
  linkToAddress: string
  linkToFile: string
  linkToPage: string
  linkToLarge: string
  focalX: string
  focalY: string
  focalHint: string

  /* Gallery */
  gallery: string
  galleryHint: string
  galleryWords: string
  galleryGrid: string
  galleryGridHint: string
  addPictures: string
  isGrid: string
  isGridHint: string
  columnsHint: string
  crop: string
  cropHint: string
  order: string
  orderNewest: string
  orderOldest: string
  orderByName: string
  orderByNameBack: string
  orderRandom: string
  orderFixed: string
  saidOrdered: string

  /* Audio */
  audio: string
  audioHint: string
  audioWords: string
  chooseAudio: string
  replaceAudio: string
  autoplay: string
  autoplayHint: string
  loop: string
  preload: string
  preloadMetadata: string
  preloadAuto: string
  preloadNone: string

  /* Video */
  video: string
  videoHint: string
  videoWords: string
  chooseVideo: string
  replaceVideo: string
  autoplayVideoHint: string
  muted: string
  controls: string
  playsInline: string
  playsInlineHint: string
  poster: string
  tracks: string
  addTrack: string
  trackNumber(place: number): string
  takeTrackAway(name: string): string
  trackLabel: string
  trackLabelHint: string
  trackLanguage: string
  trackLanguageHint: string
  trackKind: string
  trackSubtitles: string
  trackCaptions: string
  trackDescriptions: string
  trackChapters: string
  trackMetadata: string
  trackDefault: string

  /* File */
  file: string
  fileHint: string
  fileWords: string
  chooseFile: string
  replaceFile: string
  fileName: string
  downloadButton: string
  download: string
  nameLeadsTo: string
  linkToTheFile: string
  showButton: string
  copyAddress: string
  saidAddressCopied: string
  pdf: string
  showPreview: string
  showPreviewHint: string
  previewHeight: string
  previewHere: string

  /* Cover */
  cover: string
  coverHint: string
  coverWords: string
  chooseBackground: string
  replaceBackground: string
  onlyColor: string
  filmFromElsewhere: string
  contentPlace: string
  places: { readonly [place: string]: string }
  fullHeight: string
  fixed: string
  fixedHint: string
  repeated: string
  overlay: string
  overlayColor: string
  opacity: string
  opacityHint: string
  darkWords: string
  darkWordsHint: string
  tag: string
  tagNone: string
  tagHeader: string
  tagMain: string
  tagSection: string
  tagArticle: string
  tagAside: string
  tagFooter: string

  /* Media and text */
  mediaText: string
  mediaTextHint: string
  mediaTextWords: string
  chooseMedia: string
  replaceMedia: string
  mediaLeft: string
  mediaRight: string
  beside: string
  besideNone: string
  besideTop: string
  besideMiddle: string
  besideBottom: string
  mediaWidth: string
  mediaWidthHint: string
  stacks: string
  stacksHint: string
  fill: string
  fillHint: string

  /* Icon */
  icon: string
  iconHint: string
  iconWords: string
  chooseIcon: string
  flipHorizontal: string
  flipVertical: string
  rotation: string
  iconNames: { readonly [name: string]: string }

  /* Playlist */
  playlist: string
  playlistHint: string
  playlistWords: string
  addTracks: string
  track: string
  trackHint: string
  unknownArtist: string
  unknownAlbum: string
  showTracks: string
  showTracksHint: string
  showArtists: string
  showNumbers: string
  showLengths: string
  showPictures: string
  showArtwork: string
  trackOrder: string
  trackOrderUp: string
  trackOrderDown: string
  wave: string
  waveShape: string
  waveShapes: { readonly [shape: string]: string }
  waveColor: string
  waveBackground: string
  trackTitle: string
  trackArtist: string
  trackAlbum: string
  trackLength: string
  trackLengthHint: string
  trackPicture: string
}

export const englishTexts: MediaBlockTexts = {
  upload: 'Upload',
  stopUpload: 'Stop',
  uploading: (names) => `Uploading ${names}`,
  uploadStopped: 'The upload was stopped.',
  uploadFailed: 'A file did not arrive. Try it again.',
  wrongFile: 'This block cannot show a file of this kind.',
  fromLibrary: 'From the library',
  fromLibraryOf: (kind) => ({ image: 'Picture from the library', video: 'Video from the library', audio: 'Sound from the library', file: 'File from the library' })[kind],
  libraryFailed: 'The library did not open. Try it again.',
  fromAddress: 'From an address',
  address: 'Address of the file',
  addressError: 'Enter an address that starts with https:// or with /.',
  linkError: 'Enter the address of a page, a mail address or a phone number that starts with tel:.',
  dropFile: 'You can also drop a file here.',
  dropFiles: 'You can also drop files here.',
  takeAway: 'Remove',
  useFeatured: 'Picture of the page',
  featuredHere: 'The page shows its own picture here.',

  image: 'Image',
  imageHint: 'A picture, with words under it if you like',
  imageWords: 'picture photo img graphic',
  caption: 'Caption',
  chooseImage: 'Choose a picture',
  replaceImage: 'Replace the picture',
  writeOnImage: 'Write on the picture',
  alt: 'Description',
  altHint: 'What the picture shows, for people who do not see it. Leave it empty when the text says it already.',
  noAlt: 'Picture without a description',
  decorativePicture: 'Picture that is only decoration',
  decorative: 'Only decoration',
  decorativeHint: 'Screen readers skip the picture. It has no caption and no link then.',
  size: 'Size of the file',
  original: 'As it is',
  ratio: (ratio) => ratio,
  scale: 'When it does not fit',
  scaleCover: 'Fill the place and cut off the rest',
  scaleContain: 'Show all of it',
  rounded: 'Round',
  titleOfImage: 'Title',
  titleOfImageHint: 'Shown when the mouse stays on the picture.',
  linkTo: 'A click leads to',
  linkToNothing: 'Nothing',
  linkToAddress: 'An address',
  linkToFile: 'The picture itself',
  linkToPage: 'The page about the file',
  linkToLarge: 'The picture, large',
  focalX: 'Important point from the left, in percent',
  focalY: 'Important point from the top, in percent',
  focalHint: 'It stays in sight when a part of the picture is cut off.',

  gallery: 'Gallery',
  galleryHint: 'Several pictures side by side',
  galleryWords: 'images pictures photos grid album',
  galleryGrid: 'Gallery in a grid',
  galleryGridHint: 'Pictures in columns that change with the space',
  addPictures: 'Add pictures',
  isGrid: 'Columns by themselves',
  isGridHint: 'As many as there is space for.',
  columnsHint: 'From 1 to 8. Leave it empty for up to 3.',
  crop: 'Same height in a row',
  cropHint: 'Cuts off what is too much.',
  order: 'Order of the pictures',
  orderNewest: 'Newest first',
  orderOldest: 'Oldest first',
  orderByName: 'By name, from A to Z',
  orderByNameBack: 'By name, from Z to A',
  orderRandom: 'Another order on each visit',
  orderFixed: 'Always in this order',
  saidOrdered: 'The pictures have a new order.',

  audio: 'Audio',
  audioHint: 'A sound or a piece of music with a player',
  audioWords: 'sound music mp3 podcast',
  chooseAudio: 'Choose a sound',
  replaceAudio: 'Replace the sound',
  autoplay: 'Starts by itself',
  autoplayHint: 'Many people do not like that, and many browsers do not allow it.',
  loop: 'Starts again at the end',
  preload: 'Load before somebody plays it',
  preloadMetadata: 'Only its length',
  preloadAuto: 'All of it',
  preloadNone: 'Nothing',

  video: 'Video',
  videoHint: 'A film from your files',
  videoWords: 'movie film mp4 clip',
  chooseVideo: 'Choose a video',
  replaceVideo: 'Replace the video',
  autoplayVideoHint: 'Browsers only allow it without sound, so the sound goes off, too.',
  muted: 'Without sound',
  controls: 'Show the buttons of the player',
  playsInline: 'Stays in the page on phones',
  playsInlineHint: 'Without it, a phone can open the film on the whole screen.',
  poster: 'Picture before it starts',
  tracks: 'Subtitles',
  addTrack: 'Add a text file',
  trackNumber: (place) => `Text ${place}`,
  takeTrackAway: (name) => `Remove ${name}`,
  trackLabel: 'Name',
  trackLabelHint: 'What people choose in the player, such as English.',
  trackLanguage: 'Language',
  trackLanguageHint: 'Its short form, such as en or de.',
  trackKind: 'Kind',
  trackSubtitles: 'What is said',
  trackCaptions: 'What is said and heard',
  trackDescriptions: 'What is to be seen',
  trackChapters: 'Chapters',
  trackMetadata: 'For scripts',
  trackDefault: 'On from the start',

  file: 'File',
  fileHint: 'A file to download',
  fileWords: 'download pdf document attachment',
  chooseFile: 'Choose a file',
  replaceFile: 'Replace the file',
  fileName: 'Name of the file',
  downloadButton: 'Words on the button',
  download: 'Download',
  nameLeadsTo: 'The name leads to',
  linkToTheFile: 'The file',
  showButton: 'Show a button to download it',
  copyAddress: 'Copy the address',
  saidAddressCopied: 'Address copied.',
  pdf: 'PDF',
  showPreview: 'Show the file in the page',
  showPreviewHint: 'Most phones show only the name.',
  previewHeight: 'Height in pixels',
  previewHere: 'The page shows the file here.',

  cover: 'Cover',
  coverHint: 'Words on a picture, a video or a color',
  coverWords: 'banner hero background header',
  chooseBackground: 'Choose a background',
  replaceBackground: 'Replace the background',
  onlyColor: 'Only a color',
  filmFromElsewhere: 'The page shows a video from another site here.',
  contentPlace: 'Place of the words',
  places: {
    'top left': 'Top left', 'top center': 'Top', 'top right': 'Top right',
    'center left': 'Left', 'center center': 'Middle', 'center right': 'Right',
    'bottom left': 'Bottom left', 'bottom center': 'Bottom', 'bottom right': 'Bottom right',
  },
  fullHeight: 'As high as the screen',
  fixed: 'Stays in place while the page moves',
  fixedHint: 'Some phones do not show it.',
  repeated: 'Repeat it like a pattern',
  overlay: 'Color over the background',
  overlayColor: 'Color',
  opacity: 'Strength in percent',
  opacityHint: '0 shows only the background, 100 only the color.',
  darkWords: 'Dark words',
  darkWordsHint: 'For a light background.',
  tag: 'Part of the page',
  tagNone: 'Nothing special',
  tagHeader: 'Head',
  tagMain: 'Main part',
  tagSection: 'Section',
  tagArticle: 'Article',
  tagAside: 'Beside the main part',
  tagFooter: 'Foot',

  mediaText: 'Media and text',
  mediaTextHint: 'A picture or a video with words beside it',
  mediaTextWords: 'image side by side half',
  chooseMedia: 'Choose a picture or a video',
  replaceMedia: 'Replace the picture or the video',
  mediaLeft: 'Picture on the left',
  mediaRight: 'Picture on the right',
  beside: 'Place of the words beside it',
  besideNone: 'Standard',
  besideTop: 'At the top',
  besideMiddle: 'In the middle',
  besideBottom: 'At the bottom',
  mediaWidth: 'Width of the picture in percent',
  mediaWidthHint: 'From 15 to 85.',
  stacks: 'One below the other on phones',
  stacksHint: 'Otherwise they stay side by side.',
  fill: 'Fill the whole half',
  fillHint: 'Cuts off what is too much.',

  icon: 'Icon',
  iconHint: 'A small drawing, such as an arrow or a star',
  iconWords: 'symbol svg sign',
  chooseIcon: 'Choose an icon',
  flipHorizontal: 'Mirror left and right',
  flipVertical: 'Mirror top and bottom',
  rotation: 'Turn',
  iconNames: {
    'core/arrow-down': 'Arrow down', 'core/arrow-down-left': 'Arrow down to the left', 'core/arrow-down-right': 'Arrow down to the right',
    'core/arrow-left': 'Arrow to the left', 'core/arrow-right': 'Arrow to the right', 'core/arrow-up': 'Arrow up',
    'core/arrow-up-left': 'Arrow up to the left', 'core/arrow-up-right': 'Arrow up to the right', 'core/asterisk': 'Asterisk', 'core/at-symbol': 'At sign',
    'core/audio': 'Loudspeaker', 'core/bell': 'Bell', 'core/block-default': 'Box', 'core/block-meta': 'Lines in a frame',
    'core/block-table': 'Table with a title column', 'core/calendar': 'Calendar', 'core/capture-photo': 'Camera', 'core/capture-video': 'Film camera',
    'core/cart': 'Shopping cart', 'core/category': 'Tree', 'core/caution': 'Warning', 'core/chart-bar': 'Bar chart', 'core/check': 'Check mark',
    'core/chevron-down': 'Angle down', 'core/chevron-down-small': 'Small angle down', 'core/chevron-left': 'Angle to the left',
    'core/chevron-left-small': 'Small angle to the left', 'core/chevron-right': 'Angle to the right', 'core/chevron-right-small': 'Small angle to the right',
    'core/chevron-up': 'Angle up', 'core/chevron-up-down': 'Angles up and down', 'core/chevron-up-small': 'Small angle up', 'core/comment': 'Speech bubble',
    'core/cover': 'Words in a frame', 'core/create': 'Pencil on paper', 'core/desktop': 'Screen', 'core/download': 'Download',
    'core/drawer-left': 'Panel on the left', 'core/drawer-right': 'Panel on the right', 'core/envelope': 'Letter', 'core/error': 'Error',
    'core/external': 'To another site', 'core/file': 'File', 'core/folder': 'Folder', 'core/gallery': 'Pictures', 'core/group': 'Two squares',
    'core/heading': 'Heading', 'core/help': 'Question', 'core/home': 'House', 'core/image': 'Picture', 'core/info': 'Information', 'core/key': 'Key',
    'core/language': 'Language', 'core/map-marker': 'Place on a map', 'core/menu': 'Menu', 'core/mobile': 'Mobile phone',
    'core/more-horizontal': 'Three dots side by side', 'core/more-vertical': 'Three dots below each other', 'core/next': 'Next',
    'core/paragraph': 'Paragraph', 'core/payment': 'Bank card', 'core/pencil': 'Pencil', 'core/people': 'People', 'core/plus': 'Plus',
    'core/plus-circle': 'Plus in a circle', 'core/post-comments': 'Speech bubbles', 'core/previous': 'Previous', 'core/published': 'Check mark in a circle',
    'core/quote': 'Quotation marks', 'core/receipt': 'Receipt', 'core/rss': 'News feed', 'core/scheduled': 'Clock', 'core/search': 'Magnifying glass',
    'core/settings': 'Sliders', 'core/shadow': 'Shadow', 'core/share': 'Share', 'core/shield': 'Shield', 'core/shuffle': 'Shuffle',
    'core/star-empty': 'Star', 'core/star-filled': 'Full star', 'core/star-half': 'Half star', 'core/store': 'Shop', 'core/styles': 'Half circle',
    'core/symbol': 'Diamond', 'core/symbol-filled': 'Full diamond', 'core/table': 'Table', 'core/tablet': 'Tablet', 'core/tag': 'Tag',
    'core/tip': 'Light bulb', 'core/upload': 'Upload', 'core/verse': 'Feather', 'openprim/cross': 'Cross', 'openprim/minus': 'Minus',
    'openprim/heart': 'Heart', 'openprim/phone': 'Phone', 'openprim/globe': 'Globe', 'openprim/person': 'Person', 'openprim/lock': 'Lock',
    'openprim/play': 'Play',
  },

  playlist: 'Playlist',
  playlistHint: 'Several sounds in one player',
  playlistWords: 'album music songs tracks',
  addTracks: 'Add sounds',
  track: 'Track',
  trackHint: 'One more sound of the playlist',
  unknownArtist: 'Unknown artist',
  unknownAlbum: 'Unknown album',
  showTracks: 'Show the list',
  showTracksHint: 'Without it, the page has only the player.',
  showArtists: 'Show who made it',
  showNumbers: 'Show numbers',
  showLengths: 'Show how long it is',
  showPictures: 'Show pictures',
  showArtwork: 'Show the picture on the play button',
  trackOrder: 'Order',
  trackOrderUp: 'First one first',
  trackOrderDown: 'Last one first',
  wave: 'Sound wave',
  waveShape: 'Shape',
  waveShapes: { bars: 'Bars', mirror: 'Bars up and down', line: 'Line', blocks: 'Blocks', dots: 'Dots', seekbar: 'Plain line' },
  waveColor: 'Wave and play button',
  waveBackground: 'Behind the wave',
  trackTitle: 'Title',
  trackArtist: 'Artist',
  trackAlbum: 'Album',
  trackLength: 'Length',
  trackLengthHint: 'As in 3:05.',
  trackPicture: 'Picture',
}
