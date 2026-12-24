import type { Attributes, Block, BlockType } from '@openprim/blocks'
import {
  archives, avatar, breadcrumbs, calendar, categories, homeLink, latestComments, latestPosts, legacyWidget, loginout, navigation, navigationLink,
  navigationOverlayClose, navigationSubmenu, pageList, pageListItem, pattern, rss, search, siteLogo, siteTagline, siteTitle, socialLink, socialLinks,
  syncedPattern, tagCloud, templatePart, widgetGroup,
} from '@openprim/blocks/dynamic'
import type { ComponentType } from 'react'
import { PatternIcon } from '../../editor/icons'
import type { BlockChoice, EditorBlock } from '../../types'
import {
  ArchivesIcon, AvatarIcon, BreadcrumbsIcon, CalendarIcon, CategoriesIcon, CloseMenuIcon, CommentsIcon, FeedIcon, FooterIcon, HomeIcon, LatestPostsIcon,
  LoginIcon, MenuIcon, MenuLinkIcon, PagesIcon, SearchIcon, SiteLogoIcon, SiteTaglineIcon, SiteTitleIcon, SocialIcon, SubmenuIcon, TagCloudIcon, TagsIcon,
  TemplatePartIcon, WidgetIcon,
} from './icons'
import { menuKeys, menuLinkView, menuView } from './menu'
import { SERVICES } from './services'
import { settingsOf } from './settings'
import { englishTexts, type SiteBlockTexts, type Word } from './texts'
import { feedToolbar, levelToolbar, postsToolbar } from './toolbar'
import { BOXES, linkTurns, SWAPS } from './turns'
import { feedView, previewView, profileView, searchView } from './views'

export type { SiteBlockTexts } from './texts'

const PROFILE: Block = { name: socialLink.name, attributes: { service: 'chain' }, parts: [], children: [] }

/** The blocks about the site: its lists, menus, names and the parts that it keeps elsewhere. Give it your own words to change what they are called. */
export function siteBlocks(texts: Partial<SiteBlockTexts> = {}): EditorBlock[] {
  const words = { ...englishTexts, ...texts }
  const Settings = settingsOf(words)

  const choice = (type: BlockType, title: Word, hint: Word, icon: ComponentType, more: Partial<BlockChoice> = {}): BlockChoice => (
    { key: type.name.replace('core/', ''), title: words[title], hint: words[hint], icon, ...more }
  )
  const variant = (key: string, title: Word, hint: Word, icon: ComponentType, values: Attributes, looked?: Word): BlockChoice => (
    { key, title: words[title], hint: words[hint], icon, values, ...(looked && { words: words[looked] }) }
  )
  /** A block that shows what the app says about it, and can stand anywhere. */
  const shown = (type: BlockType, first: BlockChoice, more: Partial<EditorBlock> = {}): EditorBlock => (
    { type, choices: [first], View: previewView(first.title), turnsInto: BOXES, ...more }
  )
  const label = { title: words.linkText, noLinks: true }
  const looked = (word: Word) => ({ words: words[word] })

  const blocks: EditorBlock[] = [
    shown(archives, choice(archives, 'archives', 'archivesHint', ArchivesIcon, looked('archivesWords')), {
      Settings: Settings.archives,
      turnsInto: { ...SWAPS.archives, ...BOXES },
    }),
    shown(calendar, choice(calendar, 'calendar', 'calendarHint', CalendarIcon, looked('calendarWords')), {
      turnsInto: { ...SWAPS.calendar, ...BOXES },
    }),
    shown(categories, choice(categories, 'categories', 'categoriesHint', CategoriesIcon, looked('categoriesWords')), {
      choices: [
        choice(categories, 'categories', 'categoriesHint', CategoriesIcon, looked('categoriesWords')),
        variant('tags', 'tags', 'tagsHint', TagsIcon, { taxonomy: 'post_tag' }, 'tagsWords'),
      ],
      View: previewView(words.terms),
      Settings: Settings.categories,
      turnsInto: { ...SWAPS.categories, ...BOXES },
    }),
    shown(tagCloud, choice(tagCloud, 'tagCloud', 'tagCloudHint', TagCloudIcon, looked('tagCloudWords')), {
      styles: [{ name: 'outline', title: words.outline }],
      Settings: Settings.tagCloud,
      turnsInto: { ...SWAPS.tagCloud, ...BOXES },
    }),
    shown(latestPosts, choice(latestPosts, 'latestPosts', 'latestPostsHint', LatestPostsIcon, looked('latestPostsWords')), {
      Toolbar: postsToolbar(words),
      Settings: Settings.latestPosts,
    }),
    shown(latestComments, choice(latestComments, 'latestComments', 'latestCommentsHint', CommentsIcon, looked('latestCommentsWords')), {
      Settings: Settings.latestComments,
    }),
    shown(pageList, choice(pageList, 'pageList', 'pageListHint', PagesIcon, looked('pageListWords')), { Settings: Settings.pageList }),
    // The app makes the pages of a list.
    shown(pageListItem, choice(pageListItem, 'pageListItem', 'pageListHint', PagesIcon), { isOffered: false }),
    shown(rss, choice(rss, 'rss', 'rssHint', FeedIcon, looked('rssWords')), {
      View: feedView(words),
      Toolbar: feedToolbar(words),
      Settings: Settings.rss,
    }),
    {
      type: search,
      fields: { label: { title: words.searchLabel, noLinks: true }, buttonText: { title: words.searchButton, noLinks: true } },
      choices: [choice(search, 'search', 'searchHint', SearchIcon, { ...looked('searchWords'), fields: { label: words.search, buttonText: words.search } })],
      styles: [{ name: 'outline', title: words.outline }],
      View: searchView,
      Settings: Settings.search,
      turnsInto: BOXES,
    },
    shown(loginout, choice(loginout, 'loginout', 'loginoutHint', LoginIcon, looked('loginoutWords')), { Settings: Settings.loginout }),
    shown(breadcrumbs, choice(breadcrumbs, 'breadcrumbs', 'breadcrumbsHint', BreadcrumbsIcon, looked('breadcrumbsWords')), { Settings: Settings.breadcrumbs }),
    {
      type: socialLinks,
      choices: [choice(socialLinks, 'socialLinks', 'socialLinksHint', SocialIcon, { ...looked('socialLinksWords'), children: [PROFILE] })],
      styles: [{ name: 'logos-only', title: words.logosOnly }, { name: 'pill-shape', title: words.pillShape }],
      Settings: Settings.socialLinks,
      turnsInto: BOXES,
    },
    {
      type: socialLink,
      choices: [
        choice(socialLink, 'socialLink', 'socialLinksHint', SocialIcon, { values: { service: 'chain' } }),
        ...SERVICES.slice(1).map((service) => {
          const title = service.name(words)
          return { key: `social-link-${service.slug}`, title, hint: words.profileHint(title), icon: service.icon, values: { service: service.slug } }
        }),
      ],
      View: profileView(words),
      Settings: Settings.socialLink,
    },
    {
      type: navigation,
      choices: [choice(navigation, 'navigation', 'navigationHint', MenuIcon, looked('navigationWords'))],
      View: menuView(words),
      Settings: Settings.navigation,
      turnsInto: BOXES,
      extensions: [menuKeys],
    },
    // Before the other links, because Enter in a menu makes the first one that fits.
    {
      type: navigationLink,
      fields: { label: { ...label, splits: true } },
      choices: [
        choice(navigationLink, 'menuLink', 'menuLinkHint', MenuLinkIcon, { ...looked('menuLinkWords'), values: { kind: 'custom' } }),
        variant('navigation-link-page', 'pageLink', 'pageLinkHint', PagesIcon, { type: 'page', kind: 'post-type' }),
        variant('navigation-link-post', 'postLink', 'postLinkHint', LatestPostsIcon, { type: 'post', kind: 'post-type' }),
        variant('navigation-link-category', 'categoryLink', 'categoryLinkHint', CategoriesIcon, { type: 'category', kind: 'taxonomy' }),
        variant('navigation-link-tag', 'tagLink', 'tagLinkHint', TagsIcon, { type: 'tag', kind: 'taxonomy' }),
      ],
      View: menuLinkView(words),
      Settings: Settings.menuLink,
      turnsInto: linkTurns(words),
    },
    {
      type: navigationSubmenu,
      fields: { label },
      choices: [choice(navigationSubmenu, 'submenu', 'submenuHint', SubmenuIcon, { ...looked('submenuWords'), values: { kind: 'custom' } })],
      View: menuLinkView(words),
      Settings: Settings.menuLink,
    },
    {
      type: homeLink,
      fields: { label },
      choices: [choice(homeLink, 'homeLink', 'homeLinkHint', HomeIcon, { ...looked('homeLinkWords'), fields: { label: words.home } })],
      Settings: Settings.homeLink,
    },
    shown(navigationOverlayClose, choice(navigationOverlayClose, 'closeMenu', 'closeMenuHint', CloseMenuIcon), {
      Settings: Settings.overlayClose,
      isOffered: false,
    }),
    shown(siteTitle, choice(siteTitle, 'siteTitle', 'siteTitleHint', SiteTitleIcon, looked('siteTitleWords')), {
      Toolbar: levelToolbar(words),
      styles: [{ name: 'text-display', title: words.largeLetters }],
      Settings: Settings.siteTitle,
      turnsInto: { ...SWAPS.siteTitle, ...BOXES },
    }),
    shown(siteTagline, choice(siteTagline, 'siteTagline', 'siteTaglineHint', SiteTaglineIcon, looked('siteTaglineWords')), { Toolbar: levelToolbar(words) }),
    shown(siteLogo, choice(siteLogo, 'siteLogo', 'siteLogoHint', SiteLogoIcon, looked('siteLogoWords')), {
      styles: [{ name: 'rounded', title: words.rounded }, { name: 'sharp', title: words.sharp }],
      Settings: Settings.siteLogo,
      turnsInto: { ...SWAPS.siteLogo, ...BOXES },
    }),
    shown(avatar, choice(avatar, 'avatar', 'avatarHint', AvatarIcon, looked('avatarWords')), { Settings: Settings.avatar }),
    // These lead to something that only the app knows, so they come with a text or a template.
    shown(syncedPattern, choice(syncedPattern, 'syncedPattern', 'syncedPatternHint', PatternIcon), { Settings: Settings.syncedPattern, isOffered: false }),
    shown(pattern, choice(pattern, 'pattern', 'patternHint', PatternIcon), { Settings: Settings.pattern, isOffered: false }),
    shown(templatePart, choice(templatePart, 'templatePart', 'templatePartHint', TemplatePartIcon), {
      choices: [
        choice(templatePart, 'templatePart', 'templatePartHint', TemplatePartIcon),
        variant('header', 'header', 'headerHint', TemplatePartIcon, { area: 'header' }),
        variant('footer', 'footer', 'footerHint', FooterIcon, { area: 'footer' }),
      ],
      Settings: Settings.templatePart,
      isOffered: false,
    }),
    shown(legacyWidget, choice(legacyWidget, 'legacyWidget', 'legacyWidgetHint', WidgetIcon), { isOffered: false }),
    {
      type: widgetGroup,
      fields: { title: { title: words.widgetTitle } },
      choices: [choice(widgetGroup, 'widgetGroup', 'widgetGroupHint', WidgetIcon)],
      turnsInto: BOXES,
      isOffered: false,
    },
  ]
  // On the page the app fills all of them, also those that the editor draws by itself.
  return blocks.map((block) => ({ ...block, needs: ['previewBlock'] }))
}
