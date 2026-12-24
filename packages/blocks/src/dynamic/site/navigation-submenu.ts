import { MENU_ITEMS, MENUS } from './menu.js'
import { markerType } from './marker.js'

/** A link of a menu with more links below it. */
export const navigationSubmenu = markerType({
  name: 'core/navigation-submenu',
  defaults: { opensInNewTab: false, isParentSubmenu: true },
  fields: ['label'],
  order: ['label', 'type', 'description', 'rel', 'id', 'opensInNewTab', 'url', 'title', 'kind', 'isTopLevelItem', 'isParentSubmenu'],
  addresses: ['url'],
  supports: ['anchor', 'className', 'typography', 'shadow'],
  children: MENU_ITEMS,
  parents: MENUS,
})
