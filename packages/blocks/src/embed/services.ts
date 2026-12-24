import type { Attributes } from '../types.js'

const RESPONSIVE = [
  'twitter', 'youtube', 'instagram', 'soundcloud', 'spotify', 'flickr', 'vimeo', 'animoto', 'cloudup', 'collegehumor', 'crowdsignal',
  'dailymotion', 'issuu', 'kickstarter', 'mixcloud', 'pocket-casts', 'reddit', 'reverbnation', 'scribd', 'speaker-deck', 'tiktok', 'ted',
  'tumblr', 'videopress', 'wordpress-tv', 'wolfram-cloud',
]

/**
 * The services that WordPress lists as embeds of their own, by their short names, and what an embed of each has before
 * there is an address. Older texts have these names in their markers, as in `core-embed/youtube`.
 */
export const embedServices: ReadonlyMap<string, Attributes> = new Map<string, Attributes>([
  ...RESPONSIVE.map((name): [string, Attributes] => [name, { providerNameSlug: name, responsive: true }]),
  ...['facebook', 'smugmug'].map((name): [string, Attributes] => [name, { providerNameSlug: name, responsive: true, previewable: false }]),
  ...['wordpress', 'amazon-kindle', 'pinterest', 'bluesky'].map((name): [string, Attributes] => [name, { providerNameSlug: name }]),
])
