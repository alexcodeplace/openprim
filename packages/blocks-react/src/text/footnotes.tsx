import type { ComponentType } from 'react'
import { makeInert, usePreview } from '../parts'
import type { BlockViewProps } from '../types'
import type { TextBlockTexts } from './texts'

/** The place of the footnotes. The app knows them, because the content does not have them. */
export const footnotesView = (words: TextBlockTexts): ComponentType<BlockViewProps> => function FootnotesView(view) {
  const { html } = usePreview(view)
  // The app says that this HTML is clean.
  return html ? <div ref={makeInert} className="blocks-footnotes" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="blocks-footnotes">{words.footnotesHere}</p>
}
