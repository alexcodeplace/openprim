import type { Attributes, Json } from '@openprim/blocks'
import { isButtonAddress } from '@openprim/blocks/table'
import { Select, Switch } from '@openprim/ui-primitives'
import type { ComponentProps, ComponentType } from 'react'
import {
  AddressSetting, ColorSetting, PresetSetting, RecordSetting, RecordsSetting, SettingsGroup, TextSetting, styleOf, textAt, changeAt, useShell, withStyle,
  type AddressSettingProps,
} from '../../parts'
import { presetSlug, presetValue } from '../../supports/values'
import type { BlockPartProps, HostRecord, RecordKind } from '../../types'
import { serviceOf, SERVICES } from './services'
import type { SiteBlockTexts, Word } from './texts'

/* Most blocks here are nothing but settings, so each of them is a list of such lines. */

type Line = ComponentType<BlockPartProps & { readonly words: SiteBlockTexts }>

const group = (words: SiteBlockTexts, title: Word, ...lines: readonly Line[]): ComponentType<BlockPartProps> => function SiteSettings(props) {
  return <SettingsGroup title={words[title]} isOpen>{lines.map((Line, index) => <Line key={index} {...props} words={words} />)}</SettingsGroup>
}

const when = (isAsked: (values: Attributes) => boolean, line: Line): Line => function Asked(props) {
  const Shown = line
  return isAsked(props.values) ? <Shown {...props} /> : null
}
const isOn = (name: string) => (values: Attributes): boolean => values[name] === true

const flag = (name: string, label: Word): Line => ({ values, setValues, words }) => (
  <Switch label={words[label]} checked={values[name] === true} onCheckedChange={(next) => setValues({ [name]: next })} />
)

const NEW_TAB = '_blank'
/** Blocks that write the name of the window instead of yes or no. */
const target: Line = ({ values, setValues, words }) => (
  <Switch label={words.newTab} checked={values.linkTarget === NEW_TAB} onCheckedChange={(next) => setValues({ linkTarget: next ? NEW_TAB : '_self' })} />
)

const number = (name: string, label: Word): Line => ({ values, setValues, words }) => (
  <TextSetting
    label={words[label]}
    inputMode="numeric"
    value={values[name] === 0 ? '' : textAt(values, name)}
    onChange={(typed) => setValues({ [name]: /^\d{1,9}$/.test(typed) && Number(typed) > 0 ? Number(typed) : undefined })}
  />
)

const text = (name: string, label: Word, hint?: Word): Line => ({ values, setValues, words }) => (
  <TextSetting label={words[label]} {...(hint && { hint: words[hint] })} value={textAt(values, name)} onChange={(typed) => setValues({ [name]: typed || undefined })} />
)

/** What the block names, as the app finds it. 0 is the same as none. */
const record = (name: string, kind: RecordKind, label: Word, hint: Word, more: (record: HostRecord) => Attributes = () => ({})): Line => ({ values, setValues, words }) => {
  const id = values[name]
  return (
    <RecordSetting
      label={words[label]}
      typingHint={words[hint]}
      kind={kind}
      value={(typeof id === 'number' || typeof id === 'string') && id !== 0 ? id : undefined}
      onChange={(found) => setValues({ [name]: found?.id, ...(found && more(found)) })}
    />
  )
}

/** A category stands there with its number and its name. */
const idOf = (category: Json): Json | undefined => (typeof category === 'object' && category !== null && !Array.isArray(category) ? (category as Attributes).id : category)
/** WordPress has the name of the category that was chosen last in `name`, and that of every other one in `value`. */
const asEarlier = (category: Json): Json => {
  if (typeof category !== 'object' || category === null || Array.isArray(category) || 'value' in category) return category
  return Object.fromEntries(Object.entries(category as Attributes).map(([key, value]) => [key === 'name' ? 'value' : key, value]))
}
const onlyCategories: Line = ({ values, setValues, words }) => {
  const saved: readonly Json[] = Array.isArray(values.categories) ? values.categories : []
  return (
    <RecordsSetting
      label={words.onlyCategories}
      typingHint={words.onlyCategoriesHint}
      kind="term"
      taxonomy="category"
      value={saved.map(idOf).filter((id) => typeof id === 'number' || typeof id === 'string')}
      onChange={(found) => {
        const savedOne = (id: number | string) => saved.find((old) => String(idOf(old)) === String(id))
        const chosen = found.map(({ id, title }): Json => savedOne(id) ?? { id, name: title })
        const isMore = found.some(({ id }) => savedOne(id) === undefined)
        const categories = isMore ? chosen.map((category, index) => (index < chosen.length - 1 ? asEarlier(category) : category)) : chosen
        setValues({ categories: categories.length > 0 ? categories : undefined })
      }}
    />
  )
}

type Options = Readonly<Record<string, string>>

/** With the value that is there, when it is none of the usual ones. */
function Choice({ label, options, value, onChange }: { readonly label: string; readonly options: Options; readonly value: string; onChange(value: string): void }) {
  const known = value in options ? options : { ...options, [value]: value }
  return <Select label={label} value={value} options={Object.entries(known).map(([key, title]) => ({ value: key, label: title }))} onValueChange={onChange} />
}

const named = (words: SiteBlockTexts, options: Readonly<Record<string, Word>>): Options =>
  Object.fromEntries(Object.entries(options).map(([key, word]) => [key, words[word]]))

const choice = (name: string, label: Word, options: Readonly<Record<string, Word>>): Line => ({ values, setValues, words }) => (
  <Choice label={words[label]} options={named(words, options)} value={textAt(values, name)} onChange={(next) => setValues({ [name]: next || undefined })} />
)

const look = (options: Readonly<Record<string, Word>>): Line => ({ values, setValues, words }) => (
  <Choice label={words.look} options={named(words, { '': 'usual', ...options })} value={styleOf(values)} onChange={(next) => setValues(withStyle(values, next))} />
)

/** A color of the theme by its name, or an own one. The icons of profiles also keep what the color of the theme was. */
const color = (label: Word, slugName: string, ownName: string, valueName?: string): Line => function Color({ values, setValues, words }) {
  const { presets: { colors } } = useShell()
  const slug = textAt(values, slugName)
  return (
    <ColorSetting
      label={words[label]}
      presets={colors}
      value={{ slug, own: slug ? '' : textAt(values, ownName) }}
      onChange={(next) => setValues({
        [slugName]: next.slug || undefined,
        [ownName]: next.own || undefined,
        ...(valueName && { [valueName]: next.own || colors.find((preset) => preset.slug === next.slug)?.value }),
      })}
    />
  )
}

const GAP = ['style', 'spacing', 'blockGap'] as const
const gap: Line = function Gap({ values, setValues, words }) {
  const { presets: { spacing } } = useShell()
  const saved = textAt(values, ...GAP)
  const slug = presetSlug(saved, 'spacing') ?? ''
  return (
    <PresetSetting
      label={words.gap}
      presets={spacing}
      value={{ slug, own: slug ? '' : saved }}
      onChange={(next) => setValues(changeAt(values, GAP, next.slug ? presetValue('spacing', next.slug) : next.own || undefined))}
    />
  )
}

const ORDERS: Readonly<Record<string, Word>> = {
  'date desc': 'newestFirst', 'date asc': 'oldestFirst', 'title asc': 'titleAscending', 'title desc': 'titleDescending',
}
const order: Line = ({ values, setValues, words }) => (
  <Choice
    label={words.order}
    options={named(words, ORDERS)}
    value={`${textAt(values, 'orderBy')} ${textAt(values, 'order')}`}
    onChange={(next) => {
      const [orderBy = '', direction = ''] = next.split(' ')
      setValues({ orderBy, order: direction })
    }}
  />
)

/** A number and its unit, which the marker keeps apart. */
const width: Line = ({ values, setValues, words }) => {
  const size = textAt(values, 'width')
  return (
    <TextSetting
      label={words.width}
      hint={words.widthHint}
      value={size && `${size}${textAt(values, 'widthUnit') || 'px'}`}
      onChange={(typed) => {
        const [, amount, unit = 'px'] = /^(\d{1,4})\s*(%|px)?$/.exec(typed) ?? []
        if (amount || !typed) setValues({ width: amount ? Number(amount) : undefined, widthUnit: unit === '%' ? unit : undefined })
      }}
    />
  )
}

/** The address of a feed. `onLeave` is for a place where the field goes away again. */
export const FeedAddress = ({ values, setValues, words, onLeave }: Pick<ComponentProps<Line>, 'values' | 'setValues' | 'words'> & Pick<AddressSettingProps, 'onLeave'>) => (
  <AddressSetting
    label={words.feedAddress}
    value={textAt(values, 'feedURL')}
    error={words.addressError}
    isAllowed={isButtonAddress}
    savesTyping
    onSave={(feedURL) => setValues({ feedURL })}
    {...(onLeave && { onLeave })}
  />
)
const feedAddress: Line = ({ values, setValues, words }) => <FeedAddress values={values} setValues={setValues} words={words} />

const service: Line = ({ values, setValues, words }) => {
  const now = textAt(values, 'service')
  return (
    <Choice
      label={words.service}
      options={Object.fromEntries([...SERVICES, ...(now ? [serviceOf(now)] : [])].map(({ slug, name }) => [slug, name(words)]))}
      value={now}
      onChange={(next) => setValues({ service: next })}
    />
  )
}

const TERMS = { category: 'categories', post_tag: 'tags' } as const
const MUCH = { excerpt: 'excerpt', full: 'full' } as const
const SMALL_TO_LARGE = { thumbnail: 'thumbnail', medium: 'medium', large: 'large', full: 'full' } as const
const isExcerpt = (values: Attributes) => values.displayPostContent === true && values.displayPostContentRadio === 'excerpt'
const needsLabel = (values: Attributes) => values.displayAsDropdown === true && values.showLabel === true
const relation = text('rel', 'relation', 'relationHint')

/** The settings of each block that only this block has. */
export const settingsOf = (words: SiteBlockTexts) => ({
  archives: group(words, 'archives',
    choice('type', 'period', { yearly: 'year', monthly: 'month', weekly: 'week', daily: 'day' }),
    flag('displayAsDropdown', 'asDropdown'), when(isOn('displayAsDropdown'), flag('showLabel', 'showLabel')), flag('showPostCounts', 'postCounts')),
  categories: group(words, 'terms',
    choice('taxonomy', 'shows', TERMS),
    flag('displayAsDropdown', 'asDropdown'), when(isOn('displayAsDropdown'), flag('showLabel', 'showLabel')), when(needsLabel, text('label', 'label')),
    flag('showPostCounts', 'postCounts'), flag('showOnlyTopLevel', 'onlyTopLevel'), flag('showHierarchy', 'hierarchy'), flag('showEmpty', 'emptyTerms')),
  tagCloud: group(words, 'tagCloud',
    choice('taxonomy', 'shows', TERMS), number('numberOfTags', 'numberOfTags'), flag('showTagCounts', 'postCounts'),
    text('smallestFontSize', 'smallestSize', 'sizeHint'), text('largestFontSize', 'largestSize', 'sizeHint'), look({ outline: 'outline' })),
  latestPosts: group(words, 'latestPosts',
    number('postsToShow', 'numberOfPosts'), order, onlyCategories, record('selectedAuthor', 'user', 'author', 'authorHint'),
    flag('displayPostContent', 'postText'), when(isOn('displayPostContent'), choice('displayPostContentRadio', 'howMuch', MUCH)),
    when(isExcerpt, number('excerptLength', 'excerptLength')), flag('displayAuthor', 'showAuthor'), flag('displayPostDate', 'showDate'),
    flag('displayFeaturedImage', 'picture'), when(isOn('displayFeaturedImage'), choice('featuredImageSizeSlug', 'pictureSize', SMALL_TO_LARGE)),
    when(isOn('displayFeaturedImage'), choice('featuredImageAlign', 'pictureSide', { '': 'above', left: 'left', center: 'center', right: 'right' })),
    when(isOn('displayFeaturedImage'), flag('addLinkToFeaturedImage', 'pictureLink'))),
  latestComments: group(words, 'latestComments',
    number('commentsToShow', 'numberOfComments'), choice('displayContent', 'commentText', { ...MUCH, none: 'nothing' }),
    flag('displayAvatar', 'showAvatar'), flag('displayDate', 'showDate')),
  pageList: group(words, 'pageList', record('parentPageID', 'page', 'parentPage', 'parentPageHint')),
  rss: group(words, 'rss',
    feedAddress, number('itemsToShow', 'numberOfEntries'), when(({ blockLayout }) => blockLayout === 'grid', number('columns', 'columns')),
    flag('displayAuthor', 'showAuthor'), flag('displayDate', 'showDate'), flag('displayExcerpt', 'showExcerpt'),
    when(isOn('displayExcerpt'), number('excerptLength', 'excerptLength')), flag('openInNewTab', 'newTab'), when(isOn('openInNewTab'), relation)),
  search: group(words, 'search',
    flag('showLabel', 'showLabel'), text('placeholder', 'searchPlaceholder'),
    choice('buttonPosition', 'button', { 'button-outside': 'buttonOutside', 'button-inside': 'buttonInside', 'no-button': 'noButton', 'button-only': 'buttonOnly' }),
    when(({ buttonPosition }) => buttonPosition !== 'no-button', flag('buttonUseIcon', 'buttonIcon')), width,
    ({ values, setValues, words: own }) => (
      <Choice label={own.element} options={{ '': own.automatic, form: '<form>', search: '<search>' }} value={textAt(values, 'tagName')} onChange={(tagName) => setValues({ tagName })} />
    )),
  loginout: group(words, 'loginout', flag('displayLoginAsForm', 'loginForm'), flag('redirectToCurrent', 'comeBack')),
  breadcrumbs: group(words, 'breadcrumbs',
    text('separator', 'separator'), flag('showHomeItem', 'showHome'), flag('showCurrentItem', 'showCurrent'), flag('showOnHomePage', 'onHomePage'),
    flag('prefersTaxonomy', 'preferTerms')),
  socialLinks: group(words, 'socialLinks',
    choice('size', 'iconSize', { '': 'usual', 'has-small-icon-size': 'small', 'has-normal-icon-size': 'normal', 'has-large-icon-size': 'large', 'has-huge-icon-size': 'huge' }),
    flag('showLabels', 'showNames'), flag('openInNewTab', 'newTab'), look({ 'logos-only': 'logosOnly', 'pill-shape': 'pillShape' }),
    color('iconColor', 'iconColor', 'customIconColor', 'iconColorValue'),
    color('iconBackground', 'iconBackgroundColor', 'customIconBackgroundColor', 'iconBackgroundColorValue')),
  socialLink: group(words, 'socialLink', service, text('label', 'name', 'nameHint'), relation),
  navigation: group(words, 'navigation',
    record('ref', 'menu', 'savedMenu', 'savedMenuHint'), choice('submenuVisibility', 'submenus', { hover: 'onHover', click: 'onClick', always: 'always' }),
    flag('showSubmenuIcon', 'submenuArrow'), choice('overlayMenu', 'smallScreen', { mobile: 'onSmallScreen', always: 'always', never: 'never' }),
    when(({ overlayMenu }) => overlayMenu !== 'never', flag('hasIcon', 'overlayIcon')), gap,
    color('menuText', 'textColor', 'customTextColor'), color('menuBackground', 'backgroundColor', 'customBackgroundColor'),
    color('submenuText', 'overlayTextColor', 'customOverlayTextColor'), color('submenuBackground', 'overlayBackgroundColor', 'customOverlayBackgroundColor')),
  menuLink: group(words, 'menuLink', flag('opensInNewTab', 'newTab'), text('description', 'description', 'descriptionHint'), relation),
  homeLink: group(words, 'homeLink', flag('opensInNewTab', 'newTab'), text('description', 'description', 'descriptionHint')),
  overlayClose: group(words, 'closeMenu',
    choice('displayMode', 'shows', { icon: 'iconOnly', text: 'wordsOnly', both: 'iconAndWords' }),
    when(({ displayMode }) => displayMode !== 'icon', text('text', 'words'))),
  siteTitle: group(words, 'siteTitle', flag('isLink', 'leadsHome'), when(isOn('isLink'), target)),
  siteLogo: group(words, 'siteLogo',
    number('width', 'widthInPixels'), flag('isLink', 'leadsHome'), when(isOn('isLink'), target), flag('shouldSyncIcon', 'asSiteIcon'), look({ rounded: 'rounded', sharp: 'sharp' })),
  avatar: group(words, 'avatar',
    record('userId', 'user', 'user', 'userHint'), number('size', 'sizeInPixels'), flag('isLink', 'leadsToAuthor'), when(isOn('isLink'), target)),
  syncedPattern: group(words, 'syncedPattern', record('ref', 'syncedPattern', 'syncedPattern', 'patternNumberHint')),
  pattern: group(words, 'pattern', record('slug', 'pattern', 'pattern', 'shortNameHint')),
  templatePart: group(words, 'templatePart',
    record('slug', 'templatePart', 'templatePart', 'templatePartNameHint', ({ theme, area }) => ({ ...(theme && { theme }), ...(area && { area }) })), text('theme', 'theme'), text('area', 'area'),
    ({ values, setValues, words: own }) => (
      <Choice
        label={own.element}
        options={{ '': own.automatic, ...Object.fromEntries(['header', 'main', 'section', 'article', 'aside', 'footer', 'div'].map((tag) => [tag, `<${tag}>`])) }}
        value={textAt(values, 'tagName')}
        onChange={(tagName) => setValues({ tagName: tagName || undefined })}
      />
    )),
})
