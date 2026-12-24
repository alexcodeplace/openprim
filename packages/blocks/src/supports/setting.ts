import type { HtmlElement } from '../html/index.js'
import type { Attributes } from '../types.js'

/** The classes and declarations that settings add to one element. */
export interface Dress {
  id?: string
  label?: string
  readonly classes: string[]
  readonly styles: [name: string, value: string][]
}

export interface Setting {
  /** What the element says and the marker may not. */
  read?(element: HtmlElement): Attributes
  /** Adds what the element has to say. */
  write?(values: Attributes, dress: Dress): void
}

export function addStyle(dress: Dress, name: string, value: string | undefined): void {
  if (value !== undefined) dress.styles.push([name, value])
}
