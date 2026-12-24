import { assertCan } from '@openprim/util/actor'
import { flag, handleCalls, listOf, maybe, number, oneOf, orNull, read, shape, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import type { MenusDb } from './db.js'
import { addMenuItem, moveMenuItem, removeMenuItem, reorderMenuItems, updateMenuItem } from './items.js'
import { createMenu, deleteMenu, updateMenu } from './menus.js'
import type { MenuTarget } from './model.js'
import { getMenuTree, listMenus } from './read.js'
import type { ChangeOptions } from './tree-change.js'

export type HandleMenusOptions = CallOptions & ChangeOptions & { db: MenusDb }

const TEXTS = {
  MENU_NOT_FOUND: 'This is not there any more. Please load the page again.',
  MENU_VALIDATION: 'Please check what you entered.',
  'MENU_VALIDATION.key': 'Please choose another short name, with small letters, numbers and hyphens. It can be used once.',
  'MENU_VALIDATION.url': 'Please enter an address.',
  MENU_TOO_DEEP: 'The menu can not have that many levels.',
  MENU_TOO_LONG: 'The menu is full.',
  MENU_CYCLE: 'An item can not be inside itself.',
  MENU_CHANGED: 'Somebody else changed this menu. Please load it again.',
  MENU_URL_NOT_ALLOWED: 'Please enter an address that starts with https:// or with /.',
}

const target: Reads<MenuTarget> = (value, field) => {
  const { kind, ...open } = shape({ kind: oneOf('url', 'entity'), openInNew: maybe(flag) })(value, field)
  return kind === 'url' ? { kind, ...open, ...shape({ url: text })(value, field) } : { kind, ...open, ...shape({ entityType: text, entityId: text })(value, field) }
}

/**
 * The server side of the menu editor, at one address. `httpMenus` of `@openprim/menus-react` speaks to it. Reading and writing need the
 * right `menus.manage`.
 */
export async function handleMenus(request: Request, options: HandleMenusOptions): Promise<Response> {
  const { db, onChange } = options, change = { onChange }
  return handleCalls(request, { ...options, texts: { ...TEXTS, ...options.texts } }, {
    listMenus: read({}, (_input, actor) => {
      assertCan(actor, 'menus.manage')
      return listMenus(db)
    }),
    getMenuTree: read({ key: text }, ({ key }, actor) => {
      assertCan(actor, 'menus.manage')
      return getMenuTree(db, key)
    }),
    createMenu: write({ key: text, label: text }, (input, actor) => createMenu(db, actor, input, change)),
    updateMenu: write({ menuId: text, label: maybe(text) }, ({ menuId, ...patch }, actor) => updateMenu(db, actor, menuId, patch, change)),
    deleteMenu: write({ menuId: text }, ({ menuId }, actor) => deleteMenu(db, actor, menuId, change)),
    addItem: write({ menuId: text, label: text, target, parentId: maybe(orNull(text)) }, ({ menuId, label, target, parentId }, actor) =>
      addMenuItem(db, actor, menuId, { label, target, parentId: parentId ?? undefined }, change)),
    updateItem: write({ itemId: text, label: maybe(text), target: maybe(target), openInNew: maybe(flag) }, ({ itemId, ...patch }, actor) =>
      updateMenuItem(db, actor, itemId, patch, change)),
    removeItem: write({ itemId: text }, ({ itemId }, actor) => removeMenuItem(db, actor, itemId, change)),
    moveItem: write({ itemId: text, newParentId: orNull(text), newPosition: number }, ({ itemId, ...place }, actor) => moveMenuItem(db, actor, itemId, place, change)),
    reorder: write({ menuId: text, parentId: orNull(text), orderedIds: listOf(text) }, ({ menuId, parentId, orderedIds }, actor) =>
      reorderMenuItems(db, actor, menuId, parentId, orderedIds, change)),
  })
}
