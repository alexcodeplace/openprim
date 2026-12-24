import {
  code, details, footnotes, heading, list, listItem, math, paragraph, preformatted, pullquote, quote, verse,
} from '@openprim/blocks/text'
import type { EditorBlock } from '../types'
import { footnotesView } from './footnotes'
import { fromCode, fromDetails, fromHeading, fromList, fromPreformatted, fromQuote } from './foreign'
import {
  BulletedListIcon, CodeBlockIcon, DetailsIcon, FootnotesIcon, HeadingIcon, ListItemIcon, MathIcon, NumberedListIcon, ParagraphIcon,
  PreformattedIcon, PullquoteIcon, QuoteIcon, VerseIcon,
} from './icons'
import { listKeys } from './list-keys'
import { looks } from './looks'
import { mathView } from './math'
import { englishTexts, type TextBlockTexts } from './texts'
import { detailsSettings, headingToolbar, listItemToolbar, listSettings, listToolbar, paragraphSettings } from './tools'
import { itemTurns, make, turnsInto } from './turns'
import { typingRules } from './typing'

export type { TextBlockTexts } from './texts'

const BOXES = ['columns', 'details', 'group'] as const

/** The blocks for paragraphs, headings, lists, quotes, code and other texts. `texts` has your own words for them. */
export function textBlocks(texts: Partial<TextBlockTexts> = {}): EditorBlock[] {
  const words: TextBlockTexts = { ...englishTexts, ...texts }
  return [
    {
      type: paragraph,
      fields: { content: { title: words.text, splits: true } },
      element: () => 'p',
      choices: [{ key: 'paragraph', title: words.paragraph, hint: words.paragraphHint, words: words.paragraphWords, icon: ParagraphIcon }],
      styles: [{ name: 'text-display', title: words.lookLarge }],
      Settings: paragraphSettings(words),
      turnsInto: turnsInto('heading', 'list', 'quote', 'pullquote', 'code', 'preformatted', 'verse', 'buttons', ...BOXES),
      extensions: [typingRules, looks],
    },
    {
      type: heading,
      fields: { content: { title: words.heading, splits: true } },
      element: ({ level }) => `h${String(level)}`,
      choices: [
        { key: 'heading', title: words.heading, hint: words.headingHint, words: words.headingWords, icon: HeadingIcon },
        ...[1, 3, 4, 5, 6].map((level) => (
          { key: `heading-${level}`, title: words.headingOf(level), hint: words.headingHint, words: `h${level}`, icon: HeadingIcon, values: { level } }
        )),
      ],
      styles: [{ name: 'text-display', title: words.lookLarge }],
      Toolbar: headingToolbar(words),
      turnsInto: turnsInto('paragraph', 'list', 'quote', 'pullquote', ...BOXES),
      fromElement: fromHeading,
    },
    {
      type: list,
      element: ({ ordered }) => (ordered === true ? 'ol' : 'ul'),
      choices: [
        { key: 'list', title: words.bulletedList, hint: words.bulletedListHint, words: words.listWords, icon: BulletedListIcon },
        { key: 'numbered-list', title: words.numberedList, hint: words.numberedListHint, words: words.listWords, icon: NumberedListIcon, values: { ordered: true } },
      ],
      Toolbar: listToolbar(words),
      Settings: listSettings(words),
      turnsInto: turnsInto('paragraph', 'heading', 'quote', ...BOXES),
      extensions: [listKeys],
      fromElement: fromList,
    },
    {
      type: listItem,
      fields: { content: { title: words.listItem, splits: true } },
      element: () => 'li',
      choices: [{ key: 'list-item', title: words.listItem, hint: words.listItemHint, icon: ListItemIcon }],
      Toolbar: listItemToolbar(words),
      turnsInto: itemTurns,
      turnsOut: true,
    },
    {
      type: quote,
      fields: { citation: { title: words.source, last: true } },
      element: () => 'blockquote',
      choices: [{ key: 'quote', title: words.quote, hint: words.quoteHint, words: words.quoteWords, icon: QuoteIcon, children: [make(paragraph)] }],
      styles: [{ name: 'plain', title: words.lookPlain }, { name: 'plain-on-color', title: words.lookPlainOnColor }],
      turnsInto: turnsInto('paragraph', 'pullquote', 'verse', ...BOXES),
      fromElement: fromQuote,
    },
    {
      type: pullquote,
      fields: { value: { title: words.pullquoteText, stays: true }, citation: { title: words.source } },
      element: () => 'figure',
      choices: [{ key: 'pullquote', title: words.pullquote, hint: words.pullquoteHint, words: words.pullquoteWords, icon: PullquoteIcon }],
      turnsInto: turnsInto('paragraph', 'heading', 'quote', ...BOXES),
    },
    {
      type: code,
      fields: { content: { title: words.code, lines: true } },
      element: () => 'pre',
      choices: [{ key: 'code', title: words.code, hint: words.codeHint, words: words.codeWords, icon: CodeBlockIcon }],
      styles: [{ name: 'evening', title: words.lookDark }],
      turnsInto: turnsInto('paragraph', 'preformatted', 'html', ...BOXES),
      fromElement: fromCode,
    },
    {
      type: preformatted,
      fields: { content: { title: words.preformatted, lines: true } },
      element: () => 'pre',
      choices: [{ key: 'preformatted', title: words.preformatted, hint: words.preformattedHint, words: words.preformattedWords, icon: PreformattedIcon }],
      turnsInto: turnsInto('paragraph', 'code', 'verse', ...BOXES),
      fromElement: fromPreformatted,
    },
    {
      type: verse,
      fields: { content: { title: words.verse, lines: true } },
      element: () => 'pre',
      choices: [{ key: 'verse', title: words.verse, hint: words.verseHint, words: words.verseWords, icon: VerseIcon }],
      turnsInto: turnsInto('paragraph', 'quote', 'preformatted', ...BOXES),
    },
    {
      type: details,
      fields: { summary: { title: words.summary } },
      choices: [{ key: 'details', title: words.details, hint: words.detailsHint, words: words.detailsWords, icon: DetailsIcon, children: [make(paragraph)] }],
      Settings: detailsSettings(words),
      turnsInto: turnsInto('columns', 'group'),
      fromElement: fromDetails,
    },
    {
      type: math,
      choices: [{ key: 'math', title: words.math, hint: words.mathHint, words: words.mathWords, icon: MathIcon }],
      View: mathView(words),
      turnsInto: turnsInto(...BOXES),
    },
    {
      type: footnotes,
      choices: [{ key: 'footnotes', title: words.footnotes, hint: words.footnotesHint, icon: FootnotesIcon }],
      // It comes with the first note, and the app keeps the notes.
      isOffered: false,
      View: footnotesView(words),
    },
  ]
}
