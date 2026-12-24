import type { Attributes, Json } from '@openprim/blocks'
import { query, termsQuery } from '@openprim/blocks/dynamic'
import { Combobox, Select } from '@openprim/ui-primitives'
import type { ComponentType } from 'react'
import { changeAt, ColorSetting, PresetSetting, RecordsSetting, SettingsGroup, textAt, ToolButton, useShell, valueAt } from '../../parts'
import type { BlockPartProps } from '../../types'
import {
  ChoiceSetting, FlagSetting, HtmlSetting, inside, LevelMenu, LinkSettings, NewTabSetting, NumberSetting, OpenChoiceSetting, SignSetting, TimeSetting,
  WordsSetting, type Own,
} from './fields'
import { GridViewIcon, ListViewIcon } from './icons'
import { boundTo, dateOf } from './loops'
import type { EntryBlockTexts } from './texts'

type Part = (words: EntryBlockTexts) => ComponentType<BlockPartProps>
type FieldsProps = Own & { readonly words: EntryBlockTexts }

/** The settings of one kind of block, open under its name. */
const settings = (title: (words: EntryBlockTexts) => string, Fields: ComponentType<FieldsProps>): Part => (words) => (
  function EntrySettings({ values, setValues }) {
    return <SettingsGroup title={title(words)} isOpen><Fields values={values} setValues={setValues} words={words} /></SettingsGroup>
  }
)

export const levelToolbar: Part = (words) => function LevelToolbar(props) {
  return <LevelMenu words={words} {...props} />
}

export const termNameToolbar: Part = (words) => function TermNameToolbar(props) {
  return <LevelMenu words={words} hasParagraph {...props} />
}

/** Posts below each other, or side by side. */
export const templateToolbar: Part = (words) => function TemplateToolbar({ values, setValues }) {
  const isGrid = textAt(values, 'layout', 'type') === 'grid'
  return (
    <>
      <ToolButton label={words.asList} icon={ListViewIcon} pressed={!isGrid} onClick={() => { if (isGrid) setValues({ layout: { type: 'default' } }) }} />
      <ToolButton label={words.asGrid} icon={GridViewIcon} pressed={isGrid} onClick={() => { if (!isGrid) setValues({ layout: { type: 'grid', columnCount: 3 } }) }} />
    </>
  )
}

export const templateSettings = (title: (words: EntryBlockTexts) => string): Part => settings(title, ({ words }) => <p className="blocks-entry-note">{words.repeated}</p>)

export const titleSettings = settings((words) => words.postTitle.title, ({ words, ...own }) => (
  <LinkSettings {...own} words={words} label={words.linkToPost} hasRel />
))

export const excerptSettings = settings((words) => words.postExcerpt.title, ({ words, ...own }) => (
  <>
    <HtmlSetting {...own} name="moreText" label={words.moreText} hint={words.moreTextHint} />
    <FlagSetting {...own} name="showMoreOnNewLine" label={words.moreOnNewLine} />
    <NumberSetting {...own} name="excerptLength" label={words.mostWords} hint={words.mostWordsHint} min={10} max={100} />
  </>
))

function ImageFields({ words, ...own }: FieldsProps) {
  const { words: common, presets } = useShell()
  const { values, setValues } = own
  return (
    <>
      <LinkSettings {...own} words={words} label={words.linkToPost} hasRel />
      <OpenChoiceSetting
        {...own}
        name="aspectRatio"
        label={common.aspectRatio}
        options={{ 1: words.square, '4/3': '4:3', '3/4': '3:4', '3/2': '3:2', '2/3': '2:3', '16/9': '16:9', '9/16': '9:16' }}
      />
      <WordsSetting {...own} name="width" label={common.width} hint={common.sizeHint} />
      <WordsSetting
        {...own}
        setValues={({ height }) => setValues({ height, ...(height && !values.width ? { width: 'auto' } : {}) })}
        name="height"
        label={common.height}
        hint={common.sizeHint}
      />
      <ChoiceSetting {...own} name="scale" label={words.imageFit} options={{ cover: words.fitCover, contain: words.fitContain, fill: words.fitFill }} />
      <OpenChoiceSetting
        {...own}
        name="sizeSlug"
        label={words.imageSize}
        hint={words.shortNameHint}
        options={{ thumbnail: words.sizeThumbnail, medium: words.sizeMedium, large: words.sizeLarge, full: words.sizeFull }}
      />
      <ColorSetting
        label={words.overlayColor}
        presets={presets.colors}
        value={{ slug: textAt(values, 'overlayColor'), own: textAt(values, 'customOverlayColor') }}
        onChange={({ slug, own: color }) => setValues({ overlayColor: slug || undefined, customOverlayColor: color || undefined })}
      />
      {presets.gradients.length > 0 ? (
        <PresetSetting
          label={words.overlayGradient}
          presets={presets.gradients}
          value={{ slug: textAt(values, 'gradient'), own: textAt(values, 'customGradient') }}
          onChange={({ slug, own: gradient }) => setValues({ gradient: slug || undefined, customGradient: gradient || undefined })}
        />
      ) : null}
      <NumberSetting {...own} name="dimRatio" label={words.overlayStrength} hint={words.percentHint} max={100} />
      <FlagSetting {...own} name="useFirstImageFromPost" label={words.firstImage} />
    </>
  )
}

export const imageSettings = settings((words) => words.postFeaturedImage.title, ImageFields)

const DATE_BINDING = ['metadata', 'bindings', 'datetime'] as const
/** WordPress tells the date of the last change by this class, too. */
const MODIFIED = 'wp-block-post-date__modified-date'
export const modifiedDate: Attributes = { ...dateOf('modified'), className: MODIFIED }

type DateSource = 'date' | 'modified' | 'fixed'

function changeSource({ values, setValues }: Own, source: DateSource) {
  const classes = textAt(values, 'className').split(/\s+/).filter((name) => name && name !== MODIFIED)
  if (source === 'modified') classes.push(MODIFIED)
  setValues({
    ...changeAt(values, DATE_BINDING, source === 'fixed' ? undefined : boundTo(source)),
    datetime: source === 'fixed' ? new Date().toISOString() : undefined,
    className: classes.join(' ') || undefined,
  })
}

const DateFormat = ({ words, ...own }: FieldsProps) => <WordsSetting {...own} name="format" label={words.dateFormat} hint={words.dateFormatHint} />

export const dateSettings = settings((words) => words.date.title, ({ words, ...own }) => {
  const binding = valueAt(own.values, DATE_BINDING)
  const field = textAt(own.values, ...DATE_BINDING, 'args', 'field')
  const sources = { date: words.postDate.title, modified: words.postModified.title, fixed: words.dateFixed }
  const source = binding === undefined ? 'fixed' : field in sources ? field : 'other'
  return (
    <>
      <Select
        label={words.dateSource}
        value={source}
        options={Object.entries({ ...sources, ...(source === 'other' ? { other: words.dateOther } : {}) }).map(([value, label]) => ({ value, label }))}
        onValueChange={(next) => { if (next !== source) changeSource(own, next as DateSource) }}
      />
      {source === 'fixed' ? <TimeSetting {...own} name="datetime" label={words.dateAndTime} /> : null}
      <DateFormat {...own} words={words} />
      <LinkSettings {...own} words={words} label={words.linkToPost} hasTarget={false} />
    </>
  )
})

const taxonomies = (words: EntryBlockTexts) => ({ category: words.categories, post_tag: words.tags })

export const termsSettings = settings((words) => words.postTerms.title, ({ words, ...own }) => (
  <>
    <OpenChoiceSetting {...own} name="term" label={words.taxonomy} hint={words.shortNameHint} options={taxonomies(words)} />
    <SignSetting {...own} name="separator" label={words.betweenNames} />
    <SignSetting {...own} name="prefix" label={words.prefix} />
    <SignSetting {...own} name="suffix" label={words.suffix} />
  </>
))

export const authorNameSettings = settings((words) => words.postAuthorName.title, ({ words, ...own }) => (
  <LinkSettings {...own} words={words} label={words.linkToAuthor} />
))

function AuthorFields({ words, ...own }: FieldsProps) {
  const { words: common } = useShell()
  return (
    <>
      <FlagSetting {...own} name="showAvatar" label={words.showAuthorPicture} />
      {own.values.showAvatar === true ? <NumberSetting {...own} name="avatarSize" label={words.avatarSize} min={1} /> : null}
      <FlagSetting {...own} name="showBio" label={words.showBio} />
      <HtmlSetting {...own} name="byline" label={words.byline} />
      <LinkSettings {...own} words={words} label={words.linkToAuthor} />
      <ChoiceSetting
        {...own}
        name="textAlign"
        label={common.textAlignment}
        options={{ '': common.standard, left: common.textAlignLeft, center: common.textAlignCenter, right: common.textAlignRight }}
      />
    </>
  )
}

export const authorSettings = settings((words) => words.postAuthor.title, AuthorFields)

const ElementSetting = ({ words, names, ...own }: FieldsProps & { readonly names: readonly string[] }) => (
  <ChoiceSetting {...own} name="tagName" label={words.partElement} hint={words.partElementHint} options={Object.fromEntries(names.map((name) => [name, `<${name}>`]))} />
)

export const contentSettings = settings((words) => words.postContent.title, ({ words, ...own }) => (
  <ElementSetting {...own} words={words} names={['div', 'main', 'section', 'article']} />
))

const arrows = (words: EntryBlockTexts) => ({ none: words.arrowNone, arrow: words.arrowArrow, chevron: words.arrowChevron })

export const neighbourSettings = settings((words) => words.linkToPost, ({ words, ...own }) => (
  <>
    <ChoiceSetting {...own} name="type" label={words.direction} options={{ next: words.nextPost.title, previous: words.previousPost.title }} />
    <ChoiceSetting {...own} name="arrow" label={words.arrow} options={arrows(words)} />
    <FlagSetting {...own} name="showTitle" label={words.showPostTitle} />
    {own.values.showTitle === true ? <FlagSetting {...own} name="linkLabel" label={words.labelIsLink} /> : null}
    <OpenChoiceSetting {...own} name="taxonomy" label={words.sameTerm} hint={words.shortNameHint} options={{ '': words.sameTermNone, ...taxonomies(words) }} />
  </>
))

export const timeSettings = settings((words) => words.readingTime.title, ({ words, ...own }) => (
  <>
    <ChoiceSetting {...own} name="displayMode" label={words.showsWhat} options={{ time: words.readingTime.title, words: words.wordCount.title }} />
    {own.values.displayMode === 'words' ? null : (
      <>
        <FlagSetting {...own} name="displayAsRange" label={words.asRange} />
        <NumberSetting {...own} name="averageReadingSpeed" label={words.readingSpeed} min={1} />
      </>
    )}
  </>
))

export const readMoreSettings = settings((words) => words.readMore.title, ({ values, setValues }) => <NewTabSetting values={values} setValues={setValues} />)

/** What a list is sorted by, and in which direction, as one choice. */
function OrderSetting({ label, options, values, setValues }: Own & { readonly label: string; readonly options: Readonly<Record<string, string>> }) {
  const now = `${textAt(values, 'orderBy')}/${textAt(values, 'order')}`
  const known = now in options ? options : { [now]: now, ...options }
  return (
    <Select
      label={label}
      value={now}
      options={Object.entries(known).map(([value, name]) => ({ value, label: name }))}
      onValueChange={(next) => {
        const [orderBy = '', order = ''] = next.split('/')
        setValues({ orderBy, order })
      }}
    />
  )
}

const recordOf = (value: Json | undefined): Attributes => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Attributes) : {})
const idsIn = (value: Json | undefined): (number | string)[] => (Array.isArray(value) ? value.filter((id) => typeof id === 'number' || typeof id === 'string') : [])

type Side = 'include' | 'exclude'
const OTHER = { include: 'exclude', exclude: 'include' } as const

/** The terms that the posts have, and those that they do not have, by taxonomy. Without one of these names they are the first ones. */
function termsOf(taxQuery: Json | undefined): Readonly<Record<Side, Attributes>> {
  const { include, exclude, ...others } = recordOf(taxQuery)
  return { include: { ...others, ...recordOf(include) }, exclude: recordOf(exclude) }
}

/** Nothing at all when no terms are left. */
function withTerms(taxQuery: Json | undefined, side: Side, taxonomy: string, ids: readonly (number | string)[]): Json | undefined {
  const terms = termsOf(taxQuery)
  const isFilled = ([, value]: [string, Json]) => !Array.isArray(value) || value.length > 0
  const next: Attributes = { ...terms, [side]: Object.fromEntries(Object.entries({ ...terms[side], [taxonomy]: ids }).filter(isFilled)) }
  const filled = Object.entries(next).filter(([, some]) => Object.keys(recordOf(some)).length > 0)
  return filled.length > 0 ? Object.fromEntries(filled) : undefined
}

/** Categories and tags for posts, and every other taxonomy that the loop names already. Pages have none of the two, but a loop keeps them for the way back to posts. */
function TermFilters({ words, values, setValues }: FieldsProps) {
  const terms = termsOf(values.taxQuery)
  const known: Readonly<Record<string, string>> = taxonomies(words)
  const named = [...Object.keys(terms.include), ...Object.keys(terms.exclude)]
  const names = new Set(values.postType === 'page' ? named.filter((name) => !Object.hasOwn(known, name)) : [...(values.postType === 'post' ? Object.keys(known) : []), ...named])
  const filter = (taxonomy: string, side: Side, label: string) => {
    const before = idsIn(terms[side][taxonomy])
    const others = idsIn(terms[OTHER[side]][taxonomy])
    return (
      <RecordsSetting
        key={`${taxonomy} ${side}`}
        label={label}
        typingHint={words.numbersHint}
        kind="term"
        taxonomy={taxonomy}
        value={before}
        onChange={(records) => {
          // No post can have a term and not have it.
          const ids = records.map(({ id }) => id).filter((id) => before.includes(id) || !others.includes(id))
          if (String(ids) !== String(before)) setValues({ taxQuery: withTerms(values.taxQuery, side, taxonomy, ids) })
        }}
      />
    )
  }
  return (
    <>
      {[...names].flatMap((taxonomy) => {
        const title = known[taxonomy] ?? taxonomy
        return [filter(taxonomy, 'include', words.onlyTerms(title)), filter(taxonomy, 'exclude', words.withoutTerms(title))]
      })}
    </>
  )
}

function FormatFilter({ words, values, setValues }: FieldsProps) {
  const { words: common } = useShell()
  const optionOf = (format: string) => ({ value: format, label: words.formats[format] ?? format })
  return (
    <Combobox
      multiple
      label={words.onlyFormats}
      options={Object.keys(words.formats).map(optionOf)}
      value={idsIn(values.format).map((format) => optionOf(String(format)))}
      onValueChange={(chosen) => setValues({ format: chosen.map(({ value }) => value) })}
      texts={{ empty: common.linkNothing, results: common.recordsFound, remove: common.removeRecord }}
    />
  )
}

const { taxQuery: _, ...LOOP_DEFAULTS } = query.defaults.query as Attributes

export const loopSettings = settings((words) => words.loop.title, ({ words, ...own }) => {
  const list = inside(own, 'query', LOOP_DEFAULTS)
  const isInherited = list.values.inherit === true
  return (
    <>
      <Select
        label={words.listSource}
        value={isInherited ? 'page' : 'own'}
        options={[{ value: 'page', label: words.listInherited }, { value: 'own', label: words.listOwn }]}
        onValueChange={(next) => list.setValues(next === 'page' ? { inherit: true, perPage: 10 } : { inherit: false })}
      />
      {isInherited ? null : (
        <>
          <OpenChoiceSetting
            {...list}
            // As in WordPress, the terms, the authors and the words stay.
            setValues={({ postType }) => list.setValues({ postType, parents: [], format: [], ...(list.values.sticky ? { sticky: '' } : {}) })}
            name="postType"
            label={words.postType}
            hint={words.shortNameHint}
            options={{ post: words.posts, page: words.pages }}
          />
          <OrderSetting
            {...list}
            label={words.orderBy}
            options={{ 'date/desc': words.newestFirst, 'date/asc': words.oldestFirst, 'title/asc': words.titleUp, 'title/desc': words.titleDown }}
          />
          {list.values.postType === 'post' ? (
            <ChoiceSetting {...list} name="sticky" label={words.pinned} options={{ '': words.pinnedFirst, ignore: words.pinnedAsOthers, exclude: words.pinnedNever, only: words.pinnedOnly }} />
          ) : null}
          <NumberSetting {...list} name="perPage" label={words.perPage} min={1} max={100} />
          <NumberSetting {...list} name="offset" label={words.offset} hint={words.offsetHint} isText />
          <NumberSetting {...list} name="pages" label={words.maxPages} hint={words.maxPagesHint} isText />
          <FlagSetting {...list} name="excludeCurrent" label={words.withoutCurrent} />
          <WordsSetting {...list} name="search" label={words.searchedWords} />
          <TermFilters {...list} words={words} />
          <RecordsSetting
            label={words.onlyAuthors}
            typingHint={words.numbersHint}
            kind="user"
            value={textAt(list.values, 'author').split(',').map((id) => id.trim()).filter(Boolean).map((id) => (/^\d+$/.test(id) ? Number(id) : id))}
            onChange={(records) => list.setValues({ author: records.map(({ id }) => id).join(',') })}
          />
          {list.values.postType === 'post' ? <FormatFilter {...list} words={words} /> : null}
          {list.values.postType === 'page' ? (
            <RecordsSetting
              label={words.onlyInside}
              typingHint={words.numbersHint}
              kind="page"
              value={idsIn(list.values.parents)}
              onChange={(records) => list.setValues({ parents: records.map(({ id }) => id) })}
            />
          ) : null}
        </>
      )}
      <FlagSetting {...own} name="enhancedPagination" label={words.stayOnPage} />
      <ElementSetting {...own} words={words} names={['div', 'main', 'section', 'aside']} />
    </>
  )
})

const PlaceSetting = ({ words, ...own }: FieldsProps) => (
  <ChoiceSetting
    {...inside(own, 'layout', { type: 'flex' })}
    name="verticalAlignment"
    label={words.verticalPlace}
    options={{ top: words.placeTop, center: words.placeCenter, bottom: words.placeBottom, stretch: words.placeStretch }}
  />
)

export const paginationSettings = settings((words) => words.pagination.title, ({ words, ...own }) => (
  <>
    <ChoiceSetting {...own} name="paginationArrow" label={words.arrow} options={arrows(words)} />
    {own.values.paginationArrow === 'none' ? null : <FlagSetting {...own} name="showLabel" label={words.showArrowWords} />}
    <PlaceSetting {...own} words={words} />
  </>
))

export const commentsPaginationSettings = settings((words) => words.commentsPagination.title, ({ words, ...own }) => (
  <>
    <ChoiceSetting {...own} name="paginationArrow" label={words.arrow} options={arrows(words)} />
    <PlaceSetting {...own} words={words} />
  </>
))

export const numbersSettings = settings((words) => words.pageNumbers.title, ({ words, ...own }) => (
  <NumberSetting {...own} name="midSize" label={words.numbersAround} max={5} />
))

export const queryTitleSettings = settings((words) => words.archiveTitle.title, ({ words, ...own }) => (
  <>
    <ChoiceSetting
      {...own}
      name="type"
      label={words.showsWhat}
      options={{ archive: words.archiveTitle.title, search: words.searchTitle.title, 'post-type': words.postTypeTitle.title }}
    />
    {own.values.type === 'archive' || own.values.type === 'post-type' ? <FlagSetting {...own} name="showPrefix" label={words.showPrefix} /> : null}
    {own.values.type === 'search' ? <FlagSetting {...own} name="showSearchTerm" label={words.showSearchTerm} /> : null}
  </>
))

/** The content says which ones to hide, and people choose what to show. */
const Shown = ({ values, setValues, label }: Own & { readonly label: string }) => (
  <FlagSetting values={{ shown: values.hideEmpty === false }} setValues={({ shown }) => setValues({ hideEmpty: shown !== true })} name="shown" label={label} />
)

export const totalSettings = settings((words) => words.total.title, ({ words, ...own }) => (
  <ChoiceSetting {...own} name="displayType" label={words.showsWhat} options={{ 'total-results': words.totalAll, 'range-display': words.totalRange }} />
))

export const termsLoopSettings = settings((words) => words.termsLoop.title, ({ words, ...own }) => {
  const list = inside(own, 'termQuery', termsQuery.defaults.termQuery as Attributes)
  return (
    <>
      <OpenChoiceSetting {...list} name="taxonomy" label={words.taxonomy} hint={words.shortNameHint} options={taxonomies(words)} />
      <OrderSetting
        {...list}
        label={words.orderBy}
        options={{ 'name/asc': words.nameUp, 'name/desc': words.nameDown, 'count/desc': words.mostFirst, 'count/asc': words.fewestFirst }}
      />
      <NumberSetting {...list} name="perPage" label={words.mostTerms} min={1} max={100} />
      <Shown {...list} label={words.withEmpty} />
      <FlagSetting {...list} name="showNested" label={words.withNested} />
      <FlagSetting {...list} name="inherit" label={words.termsOfPage} />
      <ElementSetting {...own} words={words} names={['div', 'main', 'section', 'aside']} />
    </>
  )
})

export const termNameSettings = settings((words) => words.termName.title, ({ words, ...own }) => (
  <LinkSettings {...own} words={words} label={words.linkToTerm} hasTarget={false} />
))

export const termCountSettings = settings((words) => words.termCount.title, ({ words, ...own }) => (
  <ChoiceSetting
    {...own}
    name="bracketType"
    label={words.brackets}
    options={{ none: words.bracketsNone, round: words.bracketsRound, square: words.bracketsSquare, curly: words.bracketsCurly, angle: words.bracketsAngle }}
  />
))

export const commentsSettings = settings((words) => words.comments.title, ({ words, ...own }) => (
  <ElementSetting {...own} words={words} names={['div', 'section', 'aside']} />
))

export const commentsTitleSettings = settings((words) => words.commentsTitle.title, ({ words, ...own }) => (
  <>
    <FlagSetting {...own} name="showPostTitle" label={words.showPostTitle} />
    <FlagSetting {...own} name="showCommentsCount" label={words.showCount} />
  </>
))

export const commentAuthorSettings = settings((words) => words.commentAuthor.title, ({ words, ...own }) => (
  <LinkSettings {...own} words={words} label={words.linkToWriter} />
))

export const commentDateSettings = settings((words) => words.commentDate.title, ({ words, ...own }) => (
  <>
    <DateFormat {...own} words={words} />
    <LinkSettings {...own} words={words} label={words.linkToComment} hasTarget={false} />
  </>
))

export const commentEditSettings = settings((words) => words.commentEditLink.title, ({ values, setValues }) => <NewTabSetting values={values} setValues={setValues} />)
