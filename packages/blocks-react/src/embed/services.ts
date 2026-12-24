/** A service that has an entry of its own in the list of blocks. */
export interface Service {
  /** The name of its entry. The block saves it when the service does not answer. */
  readonly slug: string
  readonly title: string
  readonly kind: 'film' | 'sound' | 'picture' | 'pages' | 'post' | 'other'
  /** Where its pages are. Left out when their addresses do not say it. */
  readonly sites?: readonly string[]
  /** What it is called in its own answer, when that is something else. The block saves it, too. */
  readonly answersAs?: string
  /** WordPress knows it, but does not have it in the list. */
  readonly isHidden?: boolean
}

export const SERVICES: readonly Service[] = [
  { slug: 'twitter', title: 'X (Twitter)', kind: 'post', sites: ['twitter.com'], answersAs: 'x' },
  { slug: 'youtube', title: 'YouTube', kind: 'film', sites: ['youtube.com', 'youtu.be'] },
  { slug: 'facebook', title: 'Facebook', kind: 'post', isHidden: true },
  { slug: 'instagram', title: 'Instagram', kind: 'post', isHidden: true },
  { slug: 'wordpress', title: 'WordPress', kind: 'post' },
  { slug: 'soundcloud', title: 'SoundCloud', kind: 'sound', sites: ['soundcloud.com'] },
  { slug: 'spotify', title: 'Spotify', kind: 'sound', sites: ['spotify.com'] },
  { slug: 'flickr', title: 'Flickr', kind: 'picture', sites: ['flickr.com'] },
  { slug: 'vimeo', title: 'Vimeo', kind: 'film', sites: ['vimeo.com'] },
  { slug: 'animoto', title: 'Animoto', kind: 'film', sites: ['animoto.com'] },
  { slug: 'cloudup', title: 'Cloudup', kind: 'other', sites: ['cloudup.com'] },
  { slug: 'collegehumor', title: 'CollegeHumor', kind: 'film', isHidden: true },
  { slug: 'crowdsignal', title: 'Crowdsignal', kind: 'other', sites: ['poll.fm'] },
  { slug: 'dailymotion', title: 'Dailymotion', kind: 'film', sites: ['dailymotion.com'] },
  { slug: 'issuu', title: 'Issuu', kind: 'pages', sites: ['issuu.com'] },
  { slug: 'kickstarter', title: 'Kickstarter', kind: 'other', sites: ['kickstarter.com'] },
  { slug: 'mixcloud', title: 'Mixcloud', kind: 'sound', sites: ['mixcloud.com'] },
  { slug: 'pocket-casts', title: 'Pocket Casts', kind: 'sound', sites: ['pca.st'] },
  { slug: 'reddit', title: 'Reddit', kind: 'post', sites: ['reddit.com'] },
  { slug: 'reverbnation', title: 'ReverbNation', kind: 'sound', sites: ['reverbnation.com'], answersAs: 'reverbnation-embed' },
  { slug: 'scribd', title: 'Scribd', kind: 'pages', sites: ['scribd.com'] },
  { slug: 'smugmug', title: 'SmugMug', kind: 'picture', sites: ['smugmug.com'] },
  { slug: 'speaker-deck', title: 'Speaker Deck', kind: 'pages', sites: ['speakerdeck.com'] },
  { slug: 'tiktok', title: 'TikTok', kind: 'film', sites: ['tiktok.com'] },
  { slug: 'ted', title: 'TED', kind: 'film', sites: ['ted.com'] },
  { slug: 'tumblr', title: 'Tumblr', kind: 'post', sites: ['tumblr.com'] },
  { slug: 'videopress', title: 'VideoPress', kind: 'film', sites: ['videopress.com'] },
  { slug: 'wordpress-tv', title: 'WordPress.tv', kind: 'film', sites: ['wordpress.tv'], answersAs: 'wordpress-tv-embed' },
  { slug: 'amazon-kindle', title: 'Amazon Kindle', kind: 'pages', sites: ['amazon.com'], answersAs: 'amazon' },
  { slug: 'pinterest', title: 'Pinterest', kind: 'post', sites: ['pinterest.com'] },
  { slug: 'wolfram-cloud', title: 'Wolfram', kind: 'pages', sites: ['wolframcloud.com'] },
  { slug: 'bluesky', title: 'Bluesky', kind: 'post', sites: ['bsky.app'], answersAs: 'bluesky-social' },
]

/** The service of an address. */
export function serviceOf(url: string): Service | undefined {
  const site = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url)?.[1]?.toLowerCase()
  return SERVICES.find(({ sites }) => sites?.some((one) => site === one || site?.endsWith(`.${one}`)))
}
