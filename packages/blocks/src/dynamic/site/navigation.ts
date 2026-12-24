import { MENU_ITEMS } from './menu.js'
import { markerType } from './marker.js'

/** A menu: one that the app keeps, by its number in `ref`, or the blocks in it. */
export const navigation = markerType({
  name: 'core/navigation',
  defaults: {
    showSubmenuIcon: true, submenuVisibility: 'hover', overlayMenu: 'mobile', icon: 'handle', hasIcon: true, maxNestingLevel: 5, layout: { type: 'flex' },
  },
  order: [
    'ref', 'textColor', 'customTextColor', 'rgbTextColor', 'backgroundColor', 'customBackgroundColor', 'rgbBackgroundColor', 'showSubmenuIcon', 'submenuVisibility',
    'overlayMenu', 'overlay', 'icon', 'hasIcon', '__unstableLocation', 'overlayBackgroundColor', 'customOverlayBackgroundColor',
    'overlayTextColor', 'customOverlayTextColor', 'maxNestingLevel', 'templateLock',
  ],
  // Its colors have names of their own, and never stand in `style`.
  supports: ['align', 'anchor', 'ariaLabel', 'className', 'typography', 'layout'],
  alignments: ['wide', 'full'],
  children: MENU_ITEMS,
})
