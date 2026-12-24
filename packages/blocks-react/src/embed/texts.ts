/** The words of the blocks for what is shown from other sites, and for code of your own. */
export interface EmbedBlockTexts {
  embed: string
  embedHint: string
  embedWords: string
  filmHint(service: string): string
  soundHint(service: string): string
  pictureHint(service: string): string
  pagesHint(service: string): string
  postHint(service: string): string
  otherHint(service: string): string
  address: string
  addressHint: string
  addressError: string
  embedIt: string
  changeAddress: string
  /** What a screen reader calls the frame with the preview. */
  previewOf(title: string): string
  noPreview: string
  makeLink: string
  caption: string
  resizes: string
  resizesHint: string

  html: string
  htmlHint: string
  htmlWords: string
  htmlEmpty: string
  editCode: string
  css: string
  javascript: string
  previewHint: string

  shortcode: string
  shortcodeHint: string
  shortcodeWords: string
  shortcodeFieldHint: string
}

export const englishTexts: EmbedBlockTexts = {
  embed: 'Embed',
  embedHint: 'Shows a film, a song or a post from another site',
  embedWords: 'url address link video iframe oembed',
  filmHint: (service) => `A film from ${service}`,
  soundHint: (service) => `Music or a podcast from ${service}`,
  pictureHint: (service) => `A picture from ${service}`,
  pagesHint: (service) => `A document from ${service}`,
  postHint: (service) => `A post from ${service}`,
  otherHint: (service) => `Something from ${service}`,
  address: 'Address',
  addressHint: 'Copy it from the page that you want to show',
  addressError: 'Enter the address of a page, such as https://example.com/film',
  embedIt: 'Embed',
  changeAddress: 'Change the address',
  previewOf: (title) => `Preview: ${title}`,
  noPreview: 'There is no preview for this address. Visitors may only see a link.',
  makeLink: 'Make it a link',
  caption: 'Caption',
  resizes: 'Keep its shape on small screens',
  resizesHint: 'The height changes with the width',

  html: 'HTML',
  htmlHint: 'Code of your own, for what no block can do',
  htmlWords: 'code custom css javascript script style iframe',
  htmlEmpty: 'No code yet',
  editCode: 'Edit the code',
  css: 'CSS',
  javascript: 'JavaScript',
  previewHint: 'Scripts, frames and what comes from another address are only on the page, and not here.',

  shortcode: 'Shortcode',
  shortcodeHint: 'A word in brackets that a plugin fills',
  shortcodeWords: 'plugin code brackets',
  shortcodeFieldHint: 'For example: [gallery ids="1,2"]',
}
