import type { ComponentType } from 'react'
import { LinkIcon } from '../../editor/icons'
import { FeedIcon, lettersIcon, MailIcon } from './icons'
import type { SiteBlockTexts } from './texts'

export interface Service {
  /** How the content names it. */
  readonly slug: string
  name(words: SiteBlockTexts): string
  readonly icon: ComponentType
}

const network = (slug: string, name: string): Service => ({ slug, name: () => name, icon: lettersIcon(name) })

/** Where a profile can be. The content can name others, too. */
export const SERVICES: readonly Service[] = [
  { slug: 'chain', name: ({ link }) => link, icon: LinkIcon },
  { slug: 'mail', name: ({ mail }) => mail, icon: MailIcon },
  { slug: 'feed', name: ({ feed }) => feed, icon: FeedIcon },
  network('fivehundredpx', '500px'),
  network('amazon', 'Amazon'),
  network('bandcamp', 'Bandcamp'),
  network('behance', 'Behance'),
  network('bluesky', 'Bluesky'),
  network('codepen', 'CodePen'),
  network('deviantart', 'DeviantArt'),
  network('discord', 'Discord'),
  network('dribbble', 'Dribbble'),
  network('dropbox', 'Dropbox'),
  network('etsy', 'Etsy'),
  network('facebook', 'Facebook'),
  network('flickr', 'Flickr'),
  network('foursquare', 'Foursquare'),
  network('github', 'GitHub'),
  network('goodreads', 'Goodreads'),
  network('google', 'Google'),
  network('gravatar', 'Gravatar'),
  network('instagram', 'Instagram'),
  network('lastfm', 'Last.fm'),
  network('linkedin', 'LinkedIn'),
  network('mastodon', 'Mastodon'),
  network('medium', 'Medium'),
  network('meetup', 'Meetup'),
  network('patreon', 'Patreon'),
  network('pinterest', 'Pinterest'),
  network('pocket', 'Pocket'),
  network('reddit', 'Reddit'),
  network('snapchat', 'Snapchat'),
  network('soundcloud', 'SoundCloud'),
  network('spotify', 'Spotify'),
  network('telegram', 'Telegram'),
  network('threads', 'Threads'),
  network('tiktok', 'TikTok'),
  network('tumblr', 'Tumblr'),
  network('twitch', 'Twitch'),
  network('twitter', 'Twitter'),
  network('vimeo', 'Vimeo'),
  network('vk', 'VK'),
  network('whatsapp', 'WhatsApp'),
  network('wordpress', 'WordPress'),
  network('x', 'X'),
  network('yelp', 'Yelp'),
  network('youtube', 'YouTube'),
]

/** WordPress still shows it, but does not offer it any more. */
const PAST = network('skype', 'Skype')

const BY_SLUG: ReadonlyMap<string, Service> = new Map([...SERVICES, PAST].map((service) => [service.slug, service]))

/** One that this list does not have shows its short name. */
export const serviceOf = (slug: string): Service => BY_SLUG.get(slug) ?? { slug, name: ({ link }) => slug || link, icon: LinkIcon }
