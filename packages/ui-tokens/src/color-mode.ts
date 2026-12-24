/** `system` follows the light or dark setting of the computer. */
export type ColorMode = 'light' | 'dark' | 'system'

const KEY = 'openprim-color-mode'

/**
 * Put this into a `<script>` in the `<head>` of every page. It sets what somebody has chosen before the page shows, so it doesn't
 * flash in the other colors, and keeps it when Astro swaps a page.
 */
export const colorModeScript = `(()=>{const show=(html)=>{try{const mode=localStorage.getItem('${KEY}');if(mode==='light'||mode==='dark')html.dataset.mode=mode;else if(mode==='system')delete html.dataset.mode}catch{}};show(document.documentElement);document.addEventListener('astro:before-swap',(event)=>show(event.newDocument.documentElement))})()`

const listeners = new Set<() => void>()

function show(mode: ColorMode): void {
  if (mode === 'system') delete document.documentElement.dataset.mode
  else document.documentElement.dataset.mode = mode
  for (const listener of listeners) listener()
}

const isMode = (value: unknown): value is ColorMode => value === 'light' || value === 'dark' || value === 'system'

/** What shows now. `system` on the server. */
export function getColorMode(): ColorMode {
  const mode = typeof document === 'undefined' ? undefined : document.documentElement.dataset.mode
  return isMode(mode) ? mode : 'system'
}

/** Shows it at once, and remembers it in this browser. */
export function setColorMode(mode: ColorMode): void {
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    // The browser keeps nothing. Then it is for this page only.
  }
  show(mode)
}

function fromOtherTab(event: StorageEvent): void {
  if (event.key === KEY && isMode(event.newValue)) show(event.newValue)
}

/** Tells you when it changes, here or in another tab. Returns a function that stops it. */
export function subscribeToColorMode(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', fromOtherTab)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) window.removeEventListener('storage', fromOtherTab)
  }
}
