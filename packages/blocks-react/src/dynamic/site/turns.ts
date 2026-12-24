import { closeBlock, openBlock, type Attributes, type Block, type BlockType, type Support } from '@openprim/blocks'
import {
  archives, calendar, categories, homeLink, navigationLink, navigationSubmenu, pageList, search, siteLogo, siteTitle, socialLinks, tagCloud,
} from '@openprim/blocks/dynamic'
import { isButtonAddress } from '@openprim/blocks/table'
import { box, INTO_BOXES } from '../../editing/boxes'
import { withoutScripts } from '../../editing/safe'
import type { EditorBlock } from '../../types'
import { textAt } from '../../supports/values'
import type { SiteBlockTexts } from './texts'

/* What these blocks can become. */

type Turns = NonNullable<EditorBlock['turnsInto']>
type Turn = Turns[string]

const make = (type: BlockType, fields: Readonly<Record<string, string>> = {}, values: Attributes = {}, children: readonly Block[] = []): Block =>
  closeBlock(type, { values, fields, children })

export const BOXES: Turns = INTO_BOXES

/** The names of the shared settings that another block can have, too. */
const NAMES: { readonly [support in Support]?: readonly string[] } = {
  anchor: ['anchor'],
  className: ['className'],
  color: ['textColor', 'backgroundColor', 'gradient'],
  typography: ['fontSize', 'fontFamily'],
  border: ['borderColor'],
}

/** The other block in the same place, with the settings that both have. A look with a name belongs to its own block. */
const swap = (from: BlockType, to: BlockType): Turn => (block) => {
  const values = openBlock(from, block)?.values
  if (!values) return null
  const kept = new Set(['style', 'metadata', 'lock', ...to.supports.flatMap((support) => NAMES[support] ?? [])])
  const { className, align, ...others } = values
  const classes = typeof className === 'string' ? className.split(/\s+/).filter((name) => name && !name.startsWith('is-style-')).join(' ') : ''
  const fits = to.supports.includes('align') && (to.alignments ?? ['left', 'center', 'right', 'wide', 'full']).some((side) => side === align)
  return [make(to, {}, {
    ...(fits && { align: align! }),
    ...Object.fromEntries(Object.entries(others).filter(([name]) => kept.has(name))),
    ...(classes && { className: classes }),
  })]
}

export const SWAPS = {
  archives: { 'core/calendar': swap(archives, calendar) },
  calendar: { 'core/archives': swap(calendar, archives) },
  categories: { 'core/tag-cloud': swap(categories, tagCloud) },
  tagCloud: { 'core/categories': swap(tagCloud, categories) },
  siteTitle: { 'core/site-logo': swap(siteTitle, siteLogo) },
  siteLogo: { 'core/site-title': swap(siteLogo, siteTitle) },
} satisfies Readonly<Record<string, Turns>>

/** Not while there are blocks in the link that would get lost. */
const ofLink = (turn: (label: string, values: Attributes) => Block | null): Turn => (block) => {
  const content = openBlock(navigationLink, block)
  const made = content && content.children.length === 0 ? turn(content.fields.label ?? '', content.values) : null
  return made && [made]
}

/** `null` when no button may lead there. */
function buttonFor(label: string, values: Attributes): Block | null {
  const link = document.createElement('a')
  link.className = 'wp-block-button__link wp-element-button'
  const url = textAt(values, 'url')
  if (url && !isButtonAddress(url)) return null
  if (url) link.setAttribute('href', url)
  if (values.opensInNewTab === true) {
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noreferrer noopener')
  }
  // The label stood in the marker, where nobody cleans it.
  const html = `${link.outerHTML.slice(0, -'</a>'.length)}${withoutScripts(label)}</a>`
  return box('core/buttons', {}, '<div class="wp-block-buttons">', '</div>', [
    { name: 'core/button', attributes: {}, parts: [`\n<div class="wp-block-button">${html}</div>\n`], children: [] },
  ])
}

export const linkTurns = (words: SiteBlockTexts): Turns => ({
  'core/navigation-submenu': (block) => {
    const content = openBlock(navigationLink, block)
    return content && [closeBlock(navigationSubmenu, content)]
  },
  'core/home-link': ofLink((label, { description, opensInNewTab }) => (
    make(homeLink, { label }, { ...(description !== undefined && { description }), ...(opensInNewTab !== undefined && { opensInNewTab }) })
  )),
  'core/buttons': ofLink(buttonFor),
  'core/page-list': ofLink(() => make(pageList)),
  'core/search': ofLink(() => make(search, { label: words.search, buttonText: words.search })),
  'core/site-logo': ofLink(() => make(siteLogo)),
  'core/social-links': ofLink(() => make(socialLinks)),
  'core/spacer': ofLink(() => ({
    name: 'core/spacer', attributes: {}, parts: ['\n<div style="height:100px" aria-hidden="true" class="wp-block-spacer"></div>\n'], children: [],
  })),
})
