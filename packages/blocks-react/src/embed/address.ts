import type { Attributes } from '@openprim/blocks'
import { embedServices } from '@openprim/blocks/embed'
import { parse } from '../document/parse'
import { readAddress, textAt } from '../parts'
import type { HostEmbed } from '../types'
import { serviceOf, SERVICES, type Service } from './services'

/** The service that a block names. A post of a WordPress site has the name of that site. */
export function serviceIn({ providerNameSlug: name, type }: Attributes): Service | undefined {
  return SERVICES.find(({ slug, answersAs }) => name === slug || (answersAs !== undefined && name === answersAs))
    ?? (type === 'wp-embed' ? SERVICES.find(({ slug }) => slug === 'wordpress') : undefined)
}

/** What somebody typed, the way WordPress saves it. `null` when it is no address of a page. */
export function embedAddress(typed: string): string | null {
  const address = readAddress(typed)
  if (!address || !/^https?:\/\/[^/?#]/i.test(address)) return null
  return address.replace(/^(https?:\/\/)(?:www\.|mobile\.)?x\.com(?=[/?#]|$)/i, '$1twitter.com')
}

/** The number of pixels in `width` or `height`. */
export const pixels = (size: string | null): number => (/^\d+(?:\.\d+)?(?:px)?$/.test(size?.trim() ?? '') ? Number.parseFloat(size!) : 0)

const SHAPE_CLASS = /^wp-(?:embed-aspect-.+|has-aspect-ratio)$/

/** The shapes that have a class, as width and height. The first one is also for everything wider. */
const WIDEST = [21, 9] as const
const SHAPES = [WIDEST, [18, 9], [16, 9], [4, 3], [1, 1], [9, 16], [1, 2]] as const

/** The numbers of a frame are rounded, so 200 to 113 is 16 to 9. */
const ROUNDED = 0.02

/** The class that makes the page keep the shape of a film. A frame of another shape keeps its own size. */
export function shapeOf(html: string): string {
  const frame = parse(html).querySelector('iframe')
  const width = frame?.getAttribute('width') ?? null
  const height = pixels(frame?.getAttribute('height') ?? null)
  if (height === 0) return ''
  const ratio = pixels(width) / height
  // WordPress takes a frame as wide as the page for the widest one, whatever its height is.
  const isWidest = width?.trim() === '100%' || ratio > WIDEST[0] / WIDEST[1]
  const shape = isWidest ? WIDEST : SHAPES.find(([across, down]) => Math.abs(ratio - across / down) < ROUNDED)
  return shape ? `wp-embed-aspect-${shape.join('-')} wp-has-aspect-ratio` : ''
}

const classesOf = (values: Attributes): string[] => textAt(values, 'className').split(/\s+/).filter(Boolean)

/** The classes in the block that say its shape. */
export const shapeIn = (values: Attributes): string => classesOf(values).filter((name) => SHAPE_CLASS.test(name)).join(' ')

/** The classes of the block with this shape, or without one. */
export const withShape = (values: Attributes, shape = ''): string => [...classesOf(values).filter((name) => !SHAPE_CLASS.test(name)), shape].filter(Boolean).join(' ')

const slugOf = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')

/** What the block saves about an address. `found` is `null` without an answer, and `before` are the values until now. */
export function valuesFor(address: string, found: HostEmbed | null, before: Attributes = {}): Attributes {
  // WordPress saves an address without an answer without the slash at its end.
  const url = found ? address : address.replace(/^([^?#]*[^?#/])\/$/, '$1')
  // Some services are not known by the address, but only by the entry that the block was made with.
  const isSame = !before.url || before.url === address
  const chosen = isSame ? serviceIn({ providerNameSlug: before.providerNameSlug ?? null }) : undefined
  // It becomes a class of the page, as the type does.
  const name = slugOf(found?.provider ?? '')
  const service = serviceOf(address) ?? serviceIn({ providerNameSlug: name }) ?? (chosen?.sites ? undefined : chosen)
  const own: Attributes = embedServices.get(service?.slug ?? '') ?? {}
  const className = withShape(before, found && own.responsive && before.allowResponsive !== false ? shapeOf(found.html) : '')
  return {
    url,
    ...(found ? { type: slugOf(found.type) } : {}),
    ...own,
    ...(name ? { providerNameSlug: name } : {}),
    ...(className ? { className } : {}),
  }
}

const NOTHING = { url: undefined, type: undefined, providerNameSlug: undefined, responsive: undefined, className: undefined, previewable: undefined }

/** The same as a change of the block, without what it said about the address before. */
export const changeFor = (url: string, found: HostEmbed | null, before: Attributes) => ({ ...NOTHING, ...valuesFor(url, found, before) })
