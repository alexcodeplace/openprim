/** What may stand in a menu, and in a menu of a menu. */
export const MENU_ITEMS = [
  'core/navigation-link',
  'core/navigation-submenu',
  'core/home-link',
  'core/page-list',
  'core/search',
  'core/social-links',
  'core/buttons',
  'core/icon',
  'core/loginout',
  'core/site-logo',
  'core/site-title',
  'core/spacer',
] as const

/** Where a link of a menu may stand. */
export const MENUS = ['core/navigation', 'core/navigation-submenu', 'core/navigation-link'] as const
