import type { BlockType } from '../../types.js'
import { archives } from './archives.js'
import { avatar } from './avatar.js'
import { breadcrumbs } from './breadcrumbs.js'
import { calendar } from './calendar.js'
import { categories } from './categories.js'
import { homeLink } from './home-link.js'
import { latestComments } from './latest-comments.js'
import { latestPosts } from './latest-posts.js'
import { legacyWidget } from './legacy-widget.js'
import { loginout } from './loginout.js'
import { navigation } from './navigation.js'
import { navigationLink } from './navigation-link.js'
import { navigationOverlayClose } from './navigation-overlay-close.js'
import { navigationSubmenu } from './navigation-submenu.js'
import { pageList } from './page-list.js'
import { pageListItem } from './page-list-item.js'
import { pattern } from './pattern.js'
import { rss } from './rss.js'
import { search } from './search.js'
import { siteLogo } from './site-logo.js'
import { siteTagline } from './site-tagline.js'
import { siteTitle } from './site-title.js'
import { socialLink } from './social-link.js'
import { socialLinks } from './social-links.js'
import { syncedPattern } from './synced-pattern.js'
import { tagCloud } from './tag-cloud.js'
import { templatePart } from './template-part.js'
import { widgetGroup } from './widget-group.js'

export {
  archives, avatar, breadcrumbs, calendar, categories, homeLink, latestComments, latestPosts, legacyWidget, loginout, navigation, navigationLink,
  navigationOverlayClose, navigationSubmenu, pageList, pageListItem, pattern, rss, search, siteLogo, siteTagline, siteTitle, socialLink, socialLinks,
  syncedPattern, tagCloud, templatePart, widgetGroup,
}

/** The blocks about the site: its lists, menus, names and the parts that it keeps elsewhere. */
export const siteTypes: readonly BlockType[] = [
  archives, calendar, categories, tagCloud, latestPosts, latestComments, pageList, pageListItem, rss, search, loginout, breadcrumbs,
  socialLinks, socialLink, navigation, navigationLink, navigationSubmenu, homeLink, navigationOverlayClose, siteTitle, siteTagline, siteLogo,
  avatar, syncedPattern, pattern, templatePart, legacyWidget, widgetGroup,
]
