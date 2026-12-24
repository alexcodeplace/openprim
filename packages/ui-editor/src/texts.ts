/** The words of the editors. */
export interface EditorTexts {
  bold: string
  italic: string
  heading: string
  list: string
  /** The name of the row with the buttons. `field` is the `aria-label` of the editor. */
  formatting(field: string): string
  shortcuts: string
  /** The two tabs, and their name. */
  write: string
  preview: string
  view(field: string): string
  /** The name of the frame with the preview. */
  previewOf(field: string): string
  imageInserted: string
  imageInvalid: string
  imageFailed: string
}

const TEXTS: EditorTexts = {
  bold: 'Bold',
  italic: 'Italic',
  heading: 'Heading 2 (H2)',
  list: 'Bullet list',
  formatting: (field) => `${field} formatting`,
  shortcuts: 'Shortcuts: Control/Command+B and Control/Command+I.',
  write: 'Write',
  preview: 'Preview',
  view: (field) => `${field} view`,
  previewOf: (field) => `${field} preview`,
  imageInserted: 'Image inserted.',
  imageInvalid: 'The selected image is invalid.',
  imageFailed: 'The selected image could not be inserted.',
}

export const textsFor = (own?: Partial<EditorTexts>): EditorTexts => ({ ...TEXTS, ...own })
