import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { MenuClient } from './client.js'

/** The client for `handleMenus` of `@openprim/menus/http` at this address. Make it once, outside your components. */
export function httpMenus(url: string, options?: HttpOptions): MenuClient {
  const { read, write } = httpCalls(url, options)
  return {
    listMenus: () => read('listMenus'),
    getMenuTree: (key) => read('getMenuTree', { key }),
    createMenu: (input) => write('createMenu', input),
    updateMenu: (menuId, patch) => write('updateMenu', { ...patch, menuId }),
    async deleteMenu(menuId) { await write('deleteMenu', { menuId }) },
    addItem: (menuId, input) => write('addItem', { ...input, menuId }),
    updateItem: (itemId, patch) => write('updateItem', { ...patch, itemId }),
    async removeItem(itemId) { await write('removeItem', { itemId }) },
    moveItem: (itemId, place) => write('moveItem', { ...place, itemId }),
    async reorder(menuId, parentId, orderedIds) { await write('reorder', { menuId, parentId, orderedIds }) },
  }
}
