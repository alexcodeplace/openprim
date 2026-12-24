import type { EditorExtensionConfig } from './extensions'
import type { ReactNode } from 'react'
import type { EditorTexts } from './texts'

export interface EditorWidgetMediaItem {
  src: string
  alt: string
  width?: number
  height?: number
}

export interface EditorWidgetMediaRenderProps {
  disabled: boolean
  onSelect(item: EditorWidgetMediaItem): boolean
}

export interface EditorWidgetMediaAdapter {
  extensions: EditorExtensionConfig
  renderPicker(props: EditorWidgetMediaRenderProps): ReactNode
}

export type EditorWidgetErrorCode = 'invalid_media' | 'media_insert_failed'

export interface EditorWidgetError extends Error {
  readonly name: 'EditorWidgetError'
  readonly code: EditorWidgetErrorCode
}

export interface EditorWidgetProps {
  value: string
  onValueChange(html: string): void
  dir?: 'ltr' | 'rtl'
  readOnly?: boolean
  'aria-label': string
  'aria-describedby'?: string
  media?: EditorWidgetMediaAdapter
  onError?(error: EditorWidgetError): void
  /** Your own words, for example in another language. */
  texts?: Partial<EditorTexts>
  className?: string
}
