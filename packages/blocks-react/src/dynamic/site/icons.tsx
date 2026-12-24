import type { ComponentType } from 'react'
import { icon } from '../../editor/icons'

const page = <rect x="3.5" y="3" width="13" height="14" rx="1.5" />

export const ArchivesIcon = icon(<><rect x="3" y="3.5" width="14" height="4" rx="1" /><path d="M4.5 7.5V15a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5V7.5M8 11h4" /></>)
export const CalendarIcon = icon(<><rect x="3" y="4.5" width="14" height="12.5" rx="1.5" /><path d="M3 8.5h14M7 2.5v3M13 2.5v3M7 12h.01M10 12h.01M13 12h.01" /></>)
export const CategoriesIcon = icon(<path d="M3 6V4.5h5l1.5 2H17v9H3zM6.5 11h7" />)
export const TagsIcon = icon(<><path d="M3 3.5h6.5l7.5 7.5-6 6L3 9.5z" /><path strokeWidth="2.25" d="M6.5 7h.01" /></>, true)
export const TagCloudIcon = icon(<path d="M3 6h8M14 6h3M3 10.5h3M9 10.5h8M5 15h6M14 15h1" />)
export const LatestPostsIcon = icon(<><path d="M3 5h5v4H3zM11 5h6M11 8.5h4M3 13h5v3H3zM11 13h6M11 16h4" /></>, true)
export const CommentsIcon = icon(<path d="M3 4.5h14v9H9l-3.5 3v-3H3zM6.5 8h7M6.5 10.5h4" />, true)
export const PagesIcon = icon(<><path d="M6.5 3h7L17 6.5V14H6.5zM13 3v4h4" /><path d="M6.5 6H3v11h9.5v-3" /></>)
export const FeedIcon = icon(<><path d="M4 4a12 12 0 0 1 12 12M4 9a7 7 0 0 1 7 7" /><path strokeWidth="2.5" d="M5 15h.01" /></>)
export const SearchIcon = icon(<><circle cx="8.5" cy="8.5" r="5" /><path d="m12.5 12.5 4 4" /></>)
export const LoginIcon = icon(<path d="M11 3.5h5v13h-5M3 10h8.5m-3-3 3 3-3 3" />, true)
export const BreadcrumbsIcon = icon(<path d="M3 10h3m2.5-3 3 3-3 3M14 10h3" />, true)
export const SocialIcon = icon(<><circle cx="5" cy="10" r="2" /><circle cx="14.5" cy="5" r="2" /><circle cx="14.5" cy="15" r="2" /><path d="m7 9 5.5-3M7 11l5.5 3" /></>)
export const MenuIcon = icon(<path d="M3 5.5h14M3 10h14M3 14.5h14" />)
export const MenuLinkIcon = icon(<><rect x="3" y="6" width="14" height="8" rx="1.5" /><path d="M6 10h6" /></>)
export const SubmenuIcon = icon(<path d="M3 5h11M6 10h11M6 15h11" />, true)
export const HomeIcon = icon(<path d="m3 9.5 7-6 7 6M5 8v8.5h10V8M8.5 16.5v-4h3v4" />)
export const CloseMenuIcon = icon(<><circle cx="10" cy="10" r="7" /><path d="m7.5 7.5 5 5m0-5-5 5" /></>)
export const SiteTitleIcon = icon(<>{page}<path d="M7 7h6M10 7v6" /></>)
export const SiteTaglineIcon = icon(<>{page}<path d="M6.5 8h7M6.5 11.5h4.5" /></>)
export const SiteLogoIcon = icon(<><circle cx="10" cy="10" r="7" /><path d="m6 12.5 2.5-4 2 2.5 1.5-2 2 3.5" /></>)
export const AvatarIcon = icon(<><circle cx="10" cy="7" r="3" /><path d="M4 16.5a6 6 0 0 1 12 0" /></>)
export const TemplatePartIcon = icon(<>{page}<path d="M3.5 7.5h13" /></>)
export const FooterIcon = icon(<>{page}<path d="M3.5 12.5h13" /></>)
export const WidgetIcon = icon(<><rect x="3" y="3" width="14" height="14" rx="1.5" /><path d="M10 3v14M3 10h7" /></>)
export const ListIcon = icon(<path d="M7.5 5H17M7.5 10H17M7.5 15H17M3.5 5h.01M3.5 10h.01M3.5 15h.01" />, true)
export const GridIcon = icon(<><rect x="3" y="3" width="5.5" height="5.5" rx="1" /><rect x="11.5" y="3" width="5.5" height="5.5" rx="1" /><rect x="3" y="11.5" width="5.5" height="5.5" rx="1" /><rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1" /></>)
export const LevelIcon = icon(<path d="M5 4v12M13 4v12M5 10h8M16 14v2" />)
export const MailIcon = icon(<><rect x="3" y="5" width="14" height="10.5" rx="1.5" /><path d="m3.5 6.5 6.5 5 6.5-5" /></>)

/** The logos of the networks belong to them, so a network gets the first letters of its name. */
export const lettersIcon = (name: string): ComponentType => icon(
  <text x="10" y="14" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor" stroke="none">{name.slice(0, 2)}</text>,
)
