/* What the editor draws of the attributes that a text brings. The text can come from anybody, and the page around the editor
   belongs to somebody who is signed in. So nothing in it may run, load, or lie over the page. What is saved stays whole. */

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const KNOWN_SCHEME = /^(?:https?|mailto|tel|sms):/i

export function isSafeAddress(address: string): boolean {
  // A browser skips these signs, also in the middle of "javascript:".
  const read = address.replace(/[\u0000-\u0020]/g, '')
  return !SCHEME.test(read) || KNOWN_SCHEME.test(read)
}

const STYLES = /^(?:color|background-color|font-(?:size|weight|style|family)|text-(?:decoration|transform)|letter-spacing|line-height|vertical-align)$/

function shownStyle(style: string): string {
  return style.split(';').filter((part) => {
    const [name = '', value = ''] = part.split(/:(.*)/s)
    return STYLES.test(name.trim().toLowerCase()) && !/url\s*\(|[\\{}]/i.test(value)
  }).join(';')
}

const PLAIN = new Set(['title', 'lang', 'dir', 'color', 'cite', 'datetime'])

export function shownAttributes(attributes: Readonly<Record<string, string>>): Record<string, string> {
  const shown: Record<string, string> = {}
  for (const [name, value] of Object.entries(attributes)) {
    if (PLAIN.has(name)) shown[name] = value
    else if (name === 'href' && isSafeAddress(value)) shown.href = value
    else if (name === 'style') shown.style = shownStyle(value)
    else if (name === 'class') shown.class = value.split(/\s+/).filter((word) => /^(?:has|is|wp)-/.test(word)).join(' ')
  }
  for (const name of ['style', 'class']) if (!shown[name]) delete shown[name]
  return shown
}
