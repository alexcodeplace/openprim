import type { BlockEditorTexts } from '../texts'

/* Every key of the editor by what it does, as ProseMirror writes it. `Mod` is Command on a Mac and Control elsewhere. */

export const KEYS = {
  shortcuts: ['Shift-Alt-h'],
  tools: ['Alt-F10'],
  code: ['Mod-Shift-Alt-m'],
  undo: ['Mod-z'],
  redo: ['Mod-Shift-z', 'Mod-y'],
  overview: ['Shift-Alt-o'],
  settings: ['Mod-Shift-,'],
  nextPart: ['Shift-Alt-n', 'Ctrl-`'],
  partBefore: ['Shift-Alt-p', 'Ctrl-Shift-`'],
  selectMore: ['Mod-a'],
  selectOver: ['Shift-ArrowUp', 'Shift-ArrowDown'],
  leaveText: ['Escape'],
  copy: ['Mod-c'],
  cut: ['Mod-x'],
  pasteStyles: ['Mod-Alt-v'],
  repeat: ['Mod-Shift-d'],
  remove: ['Shift-Alt-z'],
  addBefore: ['Mod-Alt-t'],
  addAfter: ['Mod-Alt-y'],
  moveUp: ['Mod-Shift-Alt-t'],
  moveDown: ['Mod-Shift-Alt-y'],
  group: ['Mod-g'],
  hide: ['Mod-Shift-h'],
  rename: ['Mod-Alt-r'],
  bold: ['Mod-b'],
  italic: ['Mod-i'],
  underline: ['Mod-u'],
  strikethrough: ['Shift-Alt-d'],
  inlineCode: ['Shift-Alt-x'],
  link: ['Mod-k'],
  removeLink: ['Mod-Shift-k'],
  hardSpace: ['Mod-Shift-Space'],
  plainText: ['Shift-Alt-0', 'Shift-Alt-7'],
  closeOthers: ['Alt-l'],
} as const satisfies Readonly<Record<string, readonly string[]>>

export type KeyAct = keyof typeof KEYS

export const isMac = (): boolean => typeof navigator !== 'undefined' && /Mac|iP(?:hone|ad|od)/.test(navigator.platform)
/** On a Mac, Command and Y belong to the browser: they show the pages of before. */
export const keysOf = (act: KeyAct): readonly string[] => (KEYS[act] as readonly string[]).filter((key) => key !== 'Mod-y' || !isMac())

const ORDER = ['Meta', 'Control', 'Shift', 'Alt']
/** The parts of a key, in the order in which people read them. */
function partsOf(key: string): string[] {
  const parts = key.split('-').map((part) => ({ Mod: isMac() ? 'Meta' : 'Control', Ctrl: 'Control' })[part] ?? (part.length === 1 ? part.toUpperCase() : part))
  const place = (part: string) => (ORDER.includes(part) ? ORDER.indexOf(part) : ORDER.length)
  return parts.sort((left, right) => place(left) - place(right))
}

/** For `aria-keyshortcuts`. */
export const ariaKeys = (act: KeyAct): string => keysOf(act).map((key) => partsOf(key).join('+')).join(' ')

const SHOWN: Readonly<Record<string, string>> = { Meta: 'Cmd', Control: 'Ctrl', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc' }
const shown = (key: string): string => partsOf(key).map((part) => SHOWN[part] ?? part).join(' + ')

/** What stands in the list of all keys. */
export function shortcutsIn(words: BlockEditorTexts): readonly { readonly title: string; readonly keys: readonly string[] }[] {
  const titles: { readonly [act in KeyAct]: string } = {
    ...words, tools: words.toTools, code: words.codeOfText, underline: words.underlined,
  }
  return [
    ...(Object.keys(KEYS) as KeyAct[]).map((act) => ({ title: titles[act], keys: keysOf(act).map(shown) })),
    ...[1, 2, 3, 4, 5, 6].map((level) => ({ title: words.headingOf(level), keys: [shown(`Shift-Alt-${level}`)] })),
    { title: words.blocks, keys: ['/'] },
    { title: words.link, keys: ['[['] },
  ]
}
