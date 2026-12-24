import { isButtonAddress } from '@openprim/blocks/table'
import { useState, type ComponentType } from 'react'
import { focusText } from '../../editing/focus'
import { AddressSetting, Preview, textAt, useAround } from '../../parts'
import type { BlockViewProps } from '../../types'
import { SearchIcon } from './icons'
import { serviceOf } from './services'
import { FeedAddress } from './settings'
import type { SiteBlockTexts } from './texts'

export type View = ComponentType<BlockViewProps>

/** What the app says the page will show. Blocks that the content keeps in it stay there, out of sight. */
export const previewView = (title: string): View => function SitePreview(view) {
  return (
    <>
      {view.content ? <div hidden>{view.content}</div> : null}
      <div contentEditable={false}><Preview title={title} view={view} /></div>
    </>
  )
}

export const feedView = (words: SiteBlockTexts): View => {
  const Filled = previewView(words.rss)
  return function FeedView(view) {
    const { values, setValues, readOnly, editor } = view
    // The field stays while somebody types, because the beginning of an address can be one already.
    const [isTyping, setTyping] = useState(false)
    if (readOnly || (textAt(values, 'feedURL') && !isTyping)) return <Filled {...view} />
    return (
      <FeedAddress
        values={values}
        setValues={(change) => {
          setTyping(true)
          setValues(change)
        }}
        words={words}
        onLeave={(isKey) => {
          setTyping(false)
          if (isKey) focusText(editor)
        }}
      />
    )
  }
}

/** A search as the page has it, with its words to edit in their places. */
export const searchView: View = function SearchView({ values, content }) {
  const width = textAt(values, 'width')
  return (
    <div
      className="blocks-search-form"
      data-label={values.showLabel === false ? 'none' : undefined}
      data-button={textAt(values, 'buttonPosition')}
      data-icon={values.buttonUseIcon === true || undefined}
      style={width ? { inlineSize: `${width}${textAt(values, 'widthUnit') || 'px'}` } : undefined}
    >
      {content}
      <span contentEditable={false} className="blocks-search-box">{textAt(values, 'placeholder')}</span>
      {values.buttonUseIcon === true ? <span contentEditable={false} className="blocks-search-icon"><SearchIcon /></span> : null}
    </div>
  )
}

/** One profile. How it looks, the list around it says. */
export const profileView = (words: SiteBlockTexts): View => function ProfileView(view) {
  const { values, setValues, selected, readOnly } = view
  const list = useAround(view).at(-1)?.attributes ?? {}
  const [isTyping, setTyping] = useState(false)
  const slug = textAt(values, 'service')
  const service = serviceOf(slug)
  const { icon: Icon } = service
  const url = textAt(values, 'url')
  return (
    <>
      <span
        className="blocks-profile"
        data-size={textAt(list, 'size').replace(/^has-|-icon-size$/g, '') || undefined}
        data-missing={url ? undefined : ''}
        style={{ color: textAt(list, 'iconColorValue') || undefined, backgroundColor: textAt(list, 'iconBackgroundColorValue') || undefined }}
      >
        <Icon />
        <span className={list.showLabels === true ? undefined : 'blocks-hidden'}>{textAt(values, 'label') || service.name(words)}</span>
        {url ? null : <span className="blocks-hidden">{words.noAddress}</span>}
      </span>
      {!readOnly && (selected || isTyping) ? (
        <div className="blocks-popup" onFocus={() => setTyping(true)} onBlur={({ currentTarget, relatedTarget }) => { if (!currentTarget.contains(relatedTarget)) setTyping(false) }}>
          <AddressSetting
            label={words.address}
            value={url}
            error={words.addressError}
            isAllowed={isButtonAddress}
            // The site makes a link of a mail address by itself.
            onSave={(address) => setValues({ url: slug === 'mail' ? address?.replace(/^mailto:/i, '') : address })}
          />
        </div>
      ) : null}
    </>
  )
}
