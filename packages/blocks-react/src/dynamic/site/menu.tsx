import type { Attributes } from '@openprim/blocks'
import { isButtonAddress } from '@openprim/blocks/table'
import { Extension, type Editor } from '@tiptap/core'
import { useRef, useState, type ComponentType, type CSSProperties } from 'react'
import { fieldNodeName } from '../../document/names'
import { changeValues } from '../../editing/commands'
import { change } from '../../editing/history'
import { LinkIcon } from '../../editor/icons'
import { AddressSetting, asStyle, shownSupports, textAt } from '../../parts'
import { asCss } from '../../supports/values'
import type { BlockViewProps, HostLink } from '../../types'
import type { SiteBlockTexts } from './texts'
import { previewView, type View } from './views'

/** Two colors of a menu: each a choice of the theme, or an own one under another name. */
const colorsOf = (values: Attributes, [text, ownText]: readonly [string, string], [background, ownBackground]: readonly [string, string]) => shownSupports({ supports: ['color'] }, {
  textColor: textAt(values, text),
  backgroundColor: textAt(values, background),
  style: { color: { text: textAt(values, ownText), background: textAt(values, ownBackground) } },
})

/** A menu that the app keeps shows what the page will show. Any other one is made of the blocks in it. */
export const menuView = (words: SiteBlockTexts): View => {
  const Saved = previewView(words.navigation)
  return function MenuView(view) {
    const { values, content } = view
    if (textAt(values, 'ref')) return <Saved {...view} />
    const { className, styles } = colorsOf(values, ['textColor', 'customTextColor'], ['backgroundColor', 'customBackgroundColor'])
    const { styles: below } = colorsOf(values, ['overlayTextColor', 'customOverlayTextColor'], ['overlayBackgroundColor', 'customOverlayBackgroundColor'])
    const style = {
      ...asStyle(styles),
      '--blocks-gap': asCss(textAt(values, 'style', 'spacing', 'blockGap')) || undefined,
      '--blocks-submenu-color': below.color,
      '--blocks-submenu-background': below['background-color'],
    } as CSSProperties
    return <div className={className ? `blocks-menu ${className}` : 'blocks-menu'} style={style}>{content}</div>
  }
}

/** What the content says about a link to one of these. The app names them in its own words, in lower or upper case. */
const KINDS: ReadonlyMap<string, string> = new Map([['page', 'post-type'], ['post', 'post-type'], ['category', 'taxonomy'], ['tag', 'taxonomy']])

function linkValues({ url, kind = '', id }: Pick<HostLink, 'url' | 'kind' | 'id'>) {
  const type = kind.toLowerCase()
  const known = KINDS.get(type)
  return { type: known && type, id: known && typeof id === 'number' ? id : undefined, url, kind: known ?? 'custom' }
}

const NOWHERE = { url: undefined, id: undefined }

/** Where a link leads now. */
const targetOf = ({ type, id, url, kind }: Attributes) => ({ type, id, url, kind })

/** The words of a link, with a button for its address. */
export const menuLinkView = (words: SiteBlockTexts): View => function MenuLinkView({ values, editor, position, readOnly, content }: BlockViewProps) {
  const [isOpen, setOpen] = useState(false)
  /** Where it led when somebody opened the field. */
  const before = useRef(targetOf(values))
  const url = textAt(values, 'url')

  const save = (next: ReturnType<typeof linkValues | typeof targetOf> | typeof NOWHERE, title = '') => {
    const at = position()
    if (at === undefined) return
    change(editor, (tr) => {
      changeValues(tr, at, next)
      // A link without words gets those of its page.
      if (title && tr.doc.nodeAt(at)?.firstChild?.content.size === 0) tr.insertText(title, at + 2)
    })
  }

  return (
    <div className="blocks-menu-link">
      {content}
      {readOnly ? null : (
        <span contentEditable={false} className="blocks-menu-address">
          <button
            type="button"
            aria-expanded={isOpen}
            aria-label={url ? words.addressOf(url) : words.noAddress}
            title={url || undefined}
            data-menu-address=""
            onClick={() => {
              before.current = targetOf(values)
              setOpen(!isOpen)
            }}
          >
            <LinkIcon />
            {url ? null : words.noAddress}
          </button>
          {isOpen ? (
            <span className="blocks-popup">
              <AddressSetting
                autoFocus
                label={words.address}
                value={url}
                error={words.addressError}
                isAllowed={isButtonAddress}
                savesTyping
                onSave={(address) => save(address === undefined ? NOWHERE : linkValues({ url: address }))}
                onChoose={(link) => save(linkValues(link), link.title)}
                // The address alone would not say which page of the app it was.
                onGiveUp={() => save(before.current)}
                onLeave={(isKey) => {
                  setOpen(false)
                  if (isKey) editor.view.focus()
                }}
              />
            </span>
          ) : null}
        </span>
      )}
    </div>
  )
}

const LINK_TEXTS: ReadonlySet<string> = new Set(['core/navigation-link', 'core/navigation-submenu'].map((name) => fieldNodeName(name, 'label')))

/** Opens the address of the link that the cursor is in. */
function openAddress({ view, state }: Editor): boolean {
  const { $from } = state.selection
  if (!LINK_TEXTS.has($from.parent.type.name)) return false
  const shown = view.nodeDOM($from.before($from.depth - 1))
  // Those of the links in it stand before its own.
  const button = shown instanceof HTMLElement ? [...shown.querySelectorAll<HTMLElement>('[data-menu-address]')].at(-1) : undefined
  button?.click()
  return button !== undefined
}

export const menuKeys = Extension.create({
  name: 'menuKeys',
  addKeyboardShortcuts() {
    const { editor } = this
    return { 'Mod-k': () => editor.isEditable && openAddress(editor) }
  },
})
