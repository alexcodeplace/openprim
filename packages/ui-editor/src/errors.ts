import type { EditorWidgetError, EditorWidgetErrorCode } from './types.js'

export function createEditorWidgetError(
  code: EditorWidgetErrorCode,
  message: string,
): EditorWidgetError {
  return Object.assign(new Error(message), {
    name: 'EditorWidgetError' as const,
    code,
  })
}

export function isEditorWidgetError(value: unknown): value is EditorWidgetError {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<EditorWidgetError>
  return candidate.name === 'EditorWidgetError'
    && (candidate.code === 'invalid_media' || candidate.code === 'media_insert_failed')
    && typeof candidate.message === 'string'
}
