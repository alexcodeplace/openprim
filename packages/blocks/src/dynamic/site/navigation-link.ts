import { MENUS } from './menu.js'
import { markerType } from './marker.js'

export const navigationLink = markerType({
  name: 'core/navigation-link',
  defaults: { opensInNewTab: false },
  fields: ['label'],
  order: ['label', 'type', 'description', 'rel', 'id', 'opensInNewTab', 'url', 'title', 'kind', 'isTopLevelLink'],
  addresses: ['url'],
  supports: ['anchor', 'className', 'typography'],
  children: ['core/navigation-link', 'core/navigation-submenu', 'core/page-list'],
  parents: MENUS,
})
