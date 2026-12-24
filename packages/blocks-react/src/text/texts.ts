/** The words of the blocks for text. */
export interface TextBlockTexts {
  paragraph: string
  paragraphHint: string
  paragraphWords: string
  /** Of an empty field, and of what a screen reader calls it. */
  text: string
  dropCap: string
  dropCapHint: string
  lookLarge: string

  heading: string
  headingHint: string
  headingWords: string
  headingOf(level: number): string
  headingLevel: string

  bulletedList: string
  bulletedListHint: string
  numberedList: string
  numberedListHint: string
  listWords: string
  listItem: string
  listItemHint: string
  indent: string
  outdent: string
  numbers: string
  numbersDecimal: string
  numbersUpperAlpha: string
  numbersLowerAlpha: string
  numbersUpperRoman: string
  numbersLowerRoman: string
  firstNumber: string
  reversed: string

  quote: string
  quoteHint: string
  quoteWords: string
  source: string
  lookPlain: string
  lookPlainOnColor: string
  pullquote: string
  pullquoteHint: string
  pullquoteWords: string
  pullquoteText: string

  code: string
  codeHint: string
  codeWords: string
  lookDark: string
  preformatted: string
  preformattedHint: string
  preformattedWords: string
  verse: string
  verseHint: string
  verseWords: string

  details: string
  detailsHint: string
  detailsWords: string
  summary: string
  isOpen: string
  detailsName: string
  detailsNameHint: string

  math: string
  mathHint: string
  mathWords: string
  latex: string
  latexHint: string
  latexError: string
  noLatex: string

  footnotes: string
  footnotesHint: string
  footnotesHere: string
}

export const englishTexts: TextBlockTexts = {
  paragraph: 'Paragraph',
  paragraphHint: 'Plain text to start with',
  paragraphWords: 'text p',
  text: 'Text',
  dropCap: 'Large first letter',
  dropCapHint: 'For the beginning of a longer text',
  lookLarge: 'Large letters',

  heading: 'Heading',
  headingHint: 'Says what the next part is about',
  headingWords: 'title h1 h2 h3 h4 h5 h6',
  headingOf: (level) => `Heading ${level}`,
  headingLevel: 'Level of the heading',

  bulletedList: 'Bulleted list',
  bulletedListHint: 'Points in any order',
  numberedList: 'Numbered list',
  numberedListHint: 'Steps, or points that somebody counts',
  listWords: 'ul ol points steps bullets numbers',
  listItem: 'List item',
  listItemHint: 'One more point of the list',
  indent: 'Move in',
  outdent: 'Move out',
  numbers: 'Numbers',
  numbersDecimal: '1, 2, 3',
  numbersUpperAlpha: 'A, B, C',
  numbersLowerAlpha: 'a, b, c',
  numbersUpperRoman: 'I, II, III',
  numbersLowerRoman: 'i, ii, iii',
  firstNumber: 'First number',
  reversed: 'Count down',

  quote: 'Quote',
  quoteHint: 'Words of somebody else, with their name',
  quoteWords: 'blockquote citation cite',
  source: 'Who said it',
  lookPlain: 'Without a line',
  lookPlainOnColor: 'Without a line, on a color',
  pullquote: 'Pull quote',
  pullquoteHint: 'A sentence of your text, large',
  pullquoteWords: 'highlight blockquote',
  pullquoteText: 'A sentence that stands out',

  code: 'Code',
  codeHint: 'Shows code exactly as it is typed',
  codeWords: 'pre program snippet',
  lookDark: 'Dark',
  preformatted: 'Text with its spaces',
  preformattedHint: 'Keeps every space and line break',
  preformattedWords: 'pre monospace',
  verse: 'Poem',
  verseHint: 'Lines that end where you end them',
  verseWords: 'verse poetry lyrics song',

  details: 'Text that opens',
  detailsHint: 'A title that shows the rest when somebody clicks it',
  detailsWords: 'accordion collapse toggle summary faq',
  summary: 'Title',
  isOpen: 'Open from the start',
  detailsName: 'Name of the group',
  detailsNameHint: 'Of the blocks with the same name, only one is open at a time',

  math: 'Formula',
  mathHint: 'A formula, typed as LaTeX',
  mathWords: 'latex equation tex',
  latex: 'Formula as LaTeX',
  latexHint: 'For example: \\frac{a}{b}',
  latexError: 'This is not a complete formula yet, so the last one that worked is kept.',
  noLatex: 'This formula was not made from LaTeX. What you type here takes its place.',

  footnotes: 'Footnotes',
  footnotesHint: 'The notes of this text',
  footnotesHere: 'The page shows the footnotes here.',
}
