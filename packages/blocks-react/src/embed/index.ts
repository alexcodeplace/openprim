import type { Attributes } from '@openprim/blocks'
import { embed, embedServices, html, shortcode } from '@openprim/blocks/embed'
import type { EditorBlock } from '../types'
import { embedAddress, serviceIn, valuesFor } from './address'
import { answers as newAnswers } from './answers'
import { embedSettings, embedToolbar, embedView } from './embed'
import { htmlToolbar, htmlView } from './html'
import { EmbedIcon, FilmIcon, HtmlIcon, PagesIcon, PictureIcon, PostIcon, ShortcodeIcon, SoundIcon } from './icons'
import { embedKeys } from './keys'
import { SERVICES } from './services'
import { shortcodeView } from './shortcode'
import { englishTexts, type EmbedBlockTexts } from './texts'
import { embedTurns, htmlTurns, shortcodeTurns } from './turns'

export type { EmbedBlockTexts } from './texts'

const ICONS = { film: FilmIcon, sound: SoundIcon, picture: PictureIcon, pages: PagesIcon, post: PostIcon, other: EmbedIcon }

/** The blocks for films, songs and posts from other sites, for HTML and for shortcodes. `texts` has your own words for them. */
export function embedBlocks(texts: Partial<EmbedBlockTexts> = {}): EditorBlock[] {
  const words: EmbedBlockTexts = { ...englishTexts, ...texts }
  const answers = newAnswers()
  const hints = { film: words.filmHint, sound: words.soundHint, picture: words.pictureHint, pages: words.pagesHint, post: words.postHint, other: words.otherHint }
  return [
    {
      type: embed,
      fields: { caption: { title: words.caption } },
      choices: [
        { key: 'embed', title: words.embed, hint: words.embedHint, words: words.embedWords, icon: EmbedIcon },
        ...SERVICES.filter(({ isHidden }) => !isHidden).map(({ slug, title, kind }) => ({
          key: slug,
          title,
          hint: hints[kind](title),
          words: words.embedWords,
          icon: ICONS[kind],
          values: embedServices.get(slug)!,
          matches: (values: Attributes) => serviceIn(values)?.slug === slug,
        })),
      ],
      View: embedView(words, answers),
      Toolbar: embedToolbar(words, answers),
      Settings: embedSettings(words, answers),
      turnsInto: embedTurns,
      extensions: [embedKeys],
      fromElement: (element) => {
        const url = element.localName === 'iframe' ? embedAddress(element.getAttribute('src') ?? '') : null
        return url === null ? null : { values: valuesFor(url, null), fields: {}, children: [] }
      },
      fromAddress: async (address, { host, signal }) => {
        const url = embedAddress(address)
        const found = url && await answers.ask(url, host, signal)
        return url && found ? { values: valuesFor(url, found), fields: {}, children: [] } : null
      },
    },
    {
      type: html,
      choices: [{ key: 'html', title: words.html, hint: words.htmlHint, words: words.htmlWords, icon: HtmlIcon }],
      View: htmlView(words),
      Toolbar: htmlToolbar(words),
      turnsInto: htmlTurns,
    },
    {
      type: shortcode,
      choices: [{ key: 'shortcode', title: words.shortcode, hint: words.shortcodeHint, words: words.shortcodeWords, icon: ShortcodeIcon }],
      View: shortcodeView(words),
      turnsInto: shortcodeTurns,
    },
  ]
}
