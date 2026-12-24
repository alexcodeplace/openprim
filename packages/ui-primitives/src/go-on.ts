const ROW = 'tr, li, [role="row"], [role="listitem"], [role="treeitem"]'

function* walk(from: Element | null | undefined, step: 'nextElementSibling' | 'previousElementSibling' | 'parentElement'): Generator<HTMLElement> {
  for (let at = from?.[step]; at && at !== document.body; at = at[step]) if (at instanceof HTMLElement) yield at
}

/** Where somebody can go on when this element is gone: the next row, the one before it, and then what is around them, from the inside out. */
export function placesAround(element: HTMLElement): HTMLElement[] {
  const row = element.closest(ROW)
  const rows = [...walk(row, 'nextElementSibling'), ...walk(row, 'previousElementSibling')].filter((each) => each.matches(ROW))
  return [...rows, ...walk(element, 'parentElement')]
}

/** Gives the focus to the first of them that is still there, also when it is no button or field. */
export function goOnAt(places: readonly (HTMLElement | null | undefined)[]): void {
  const place = places.find((each) => each?.isConnected)
  if (!place) return
  place.focus()
  if (document.activeElement === place) return
  place.tabIndex = -1
  place.focus()
}
