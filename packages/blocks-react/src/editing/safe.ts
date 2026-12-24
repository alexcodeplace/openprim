import { cleanBlocks } from '@openprim/blocks'
import { pictureAddress } from '@openprim/blocks/media'
import { isSafeAddress } from '../document/shown'

/* What comes from another page can be made by anybody, and is saved with the rights of whoever pastes it. So nothing in it
   may run. What was copied in this editor is in a text already, and stays as it is. */

const ACTIVE = 'base, link, meta, noscript, script, template'
/** Only words stand in these, but elements when a drawing is around them. A page that reads such words in another place could find a script in them. */
const WORDS_ONLY = 'iframe, noembed, noframes, plaintext, style, textarea, title, xmp'
const ADDRESSES = new Set(['action', 'cite', 'data', 'formaction', 'href', 'poster', 'src', 'xlink:href'])

const isGood = (address: string): boolean => isSafeAddress(address) || pictureAddress(address) !== undefined

/** Takes out everything that runs, or leads to something that does. `false` when there was nothing. */
export function removeScripts(page: DocumentFragment): boolean {
  let isChanged = false
  const changing = [...page.querySelectorAll('animate, set')].filter((element) => /^(?:xlink:)?href$/i.test(element.getAttribute('attributeName') ?? ''))
  for (const element of [...page.querySelectorAll(ACTIVE), ...changing]) {
    element.remove()
    isChanged = true
  }
  for (const element of page.querySelectorAll(WORDS_ONLY)) {
    if (!element.firstElementChild && !element.textContent?.includes('<')) continue
    element.textContent = ''
    isChanged = true
  }
  for (const element of page.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      if (!name.startsWith('on') && name !== 'srcdoc' && (!ADDRESSES.has(name) || isGood(value))) continue
      element.removeAttribute(name)
      isChanged = true
    }
  }
  return isChanged
}

/** What can be in the code, but not in the document that was made of it: a cell without its table, a second <body>, and in some browsers what stands in a <select>. */
const HIDDEN = /[\s"'/]on\w+\s*=|<select/i

/** HTML without scripts. When there are none in it, it comes back to the letter. */
export function withoutScripts(html: string): string {
  // Written HTML can be read as something else the next time. So it is only good when nothing more is found in it.
  for (let turn = 0; turn < 5; turn += 1) {
    const template = document.createElement('template')
    template.innerHTML = html
    if (!removeScripts(template.content) && (turn > 0 || !HIDDEN.test(html))) return html
    html = template.innerHTML
  }
  return ''
}

let own = ''

/** Remembers what this editor puts into the clipboard. */
export function keepCopied(code: string): string {
  own = code.trim()
  return code
}

/** Code from the clipboard. What another page put there has no scripts any more. */
export const pastedCode = (code: string): string => (code.trim() === own ? code : cleanBlocks(code, withoutScripts))
