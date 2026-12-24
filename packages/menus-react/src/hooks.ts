import { useCall, useList, useListWithCall, useLoad, type LoadOptions } from '@openprim/util/react'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { MenuClient, MenuItemNode, MenuRow, MenuTarget, MenuTree } from './client.js'

function removeNodeFromTree(items: MenuItemNode[], itemId: string): MenuItemNode[] {
  return items
    .filter((item) => item.id !== itemId)
    .map((item) => ({ ...item, children: removeNodeFromTree(item.children, itemId) }))
}

function findNodeInTree(items: MenuItemNode[], itemId: string): MenuItemNode | null {
  for (const item of items) {
    if (item.id === itemId) return item
    const found = findNodeInTree(item.children, itemId)
    if (found) return found
  }
  return null
}

function updateSubtreeDepth(node: MenuItemNode, parentDepth: number): MenuItemNode {
  const depth = parentDepth + 1
  return {
    ...node,
    depth,
    children: node.children.map((child, index) => ({
      ...updateSubtreeDepth(child, depth),
      position: index,
    })),
  }
}

/** What the new order does not name stays at the end: it can have come since. */
function inOrder(items: MenuItemNode[], orderedIds: string[]): MenuItemNode[] {
  const named = orderedIds.flatMap((id) => items.filter((item) => item.id === id))
  return [...named, ...items.filter((item) => !orderedIds.includes(item.id))]
}

function applyReorderToTree(
  items: MenuItemNode[],
  parentId: string | null,
  orderedIds: string[],
): MenuItemNode[] {
  if (parentId === null) {
    return inOrder(items, orderedIds).map((node, position) => ({ ...node, position, parentId: null, depth: 0 }))
  }
  return items.map((item) => {
    if (item.id === parentId) {
      const children = inOrder(item.children, orderedIds).map((node, position) => ({ ...node, position, parentId, depth: item.depth + 1 }))
      return { ...item, children }
    }
    return { ...item, children: applyReorderToTree(item.children, parentId, orderedIds) }
  })
}

function applyMoveToTree(
  items: MenuItemNode[],
  itemId: string,
  newParentId: string | null,
  newPosition: number,
): MenuItemNode[] {
  const node = findNodeInTree(items, itemId)
  if (!node) return items

  const without = removeNodeFromTree(items, itemId)
  // The place can be gone, when a change before this one was taken back.
  if (newParentId !== null && !findNodeInTree(without, newParentId)) return items

  if (newParentId === null) {
    const roots = [...without]
    const moved = {
      ...node,
      parentId: null,
      depth: 0,
      children: node.children.map((child, index) => ({
        ...updateSubtreeDepth(child, 0),
        position: index,
      })),
    }
    roots.splice(newPosition, 0, moved)
    return roots.map((item, position) => ({ ...item, position }))
  }

  return insertNodeUnderParent(without, newParentId, newPosition, node)
}

function insertNodeUnderParent(
  items: MenuItemNode[],
  parentId: string,
  position: number,
  node: MenuItemNode,
): MenuItemNode[] {
  return items.map((item) => {
    if (item.id === parentId) {
      const parentDepth = item.depth
      const moved = {
        ...node,
        parentId,
        depth: parentDepth + 1,
        children: node.children.map((child, index) => ({
          ...updateSubtreeDepth(child, parentDepth + 1),
          position: index,
        })),
      }
      const children = [...item.children]
      children.splice(position, 0, moved)
      return {
        ...item,
        children: children.map((child, index) => ({ ...child, position: index })),
      }
    }
    return {
      ...item,
      children: insertNodeUnderParent(item.children, parentId, position, node),
    }
  })
}

const onePage = (items: MenuRow[]) => ({ items, nextCursor: null })

/** Any change of a menu, one hook for all of them. `deps` are what they belong to. */
function useChange(deps: readonly unknown[]) {
  const call = useCall((work: () => Promise<unknown>) => work(), deps)
  return { call, change: call.run as <T>(work: () => Promise<T>) => Promise<T> }
}

/** All menus, and what can be done with them. When a change fails, the call throws, `error` says why, and the list is as before. */
export function useMenus(client: MenuClient, { initialData }: LoadOptions<MenuRow[]> = {}) {
  const list = useList(async () => onePage(await client.listMenus()), [], { client, initialData: initialData && onePage(initialData) })
  const { setItems } = list
  const { call, change } = useChange([client])

  const actions = useMemo(() => {
    return {
      createMenu: (input: { key: string; label: string }) => change(async () => {
        const row = await client.createMenu(input)
        setItems((menus) => [...menus.filter((menu) => menu.id !== row.id), row])
        return row
      }),
      updateMenu: (menuId: string, patch: { label?: string }) => change(async () => {
        const row = await client.updateMenu(menuId, patch)
        setItems((menus) => menus.map((menu) => (menu.id === menuId ? row : menu)))
        return row
      }),
      deleteMenu: (menuId: string) => change(async () => {
        const without = (menus: MenuRow[]) => menus.filter((menu) => menu.id !== menuId)
        let at = -1, gone: MenuRow | undefined
        setItems((menus) => {
          at = menus.findIndex((menu) => menu.id === menuId)
          gone = menus[at]
          return without(menus)
        })
        try {
          await client.deleteMenu(menuId)
        } catch (reason) {
          // Only this one comes back: the others can have changed meanwhile.
          const row = gone
          if (row) setItems((menus) => (menus.some((menu) => menu.id === menuId) ? menus : [...menus.slice(0, at), row, ...menus.slice(at)]))
          throw reason
        }
        // The list can have loaded again meanwhile.
        setItems(without)
      }),
    }
  }, [client, change, setItems])

  const { items, loading, reload } = useListWithCall(list, call)
  return { items, loading, reload, pending: call.pending, ...actions, get error() { return call.error ?? list.error } }
}

type Update = (items: MenuItemNode[]) => MenuItemNode[]
interface Loaded { tree: MenuTree | null }
/** A change that shows before the server has answered. When it is saved, `savedOn` is the tree that it shows on until the next one is there. */
interface Change { update: Update; client: MenuClient; key: string; savedOn?: { loaded: Loaded | undefined } }

/** One menu with its entries, and what can be done with them. A change shows at once. When it fails, the call throws, `error` says why, and the menu is as before. */
export function useMenuTree(client: MenuClient, key: string, { initialData }: LoadOptions<MenuTree | null> = {}) {
  // In an object of its own, so that every answer is a new one.
  const load = useLoad(async (): Promise<Loaded> => ({ tree: await client.getMenuTree(key) }), [key], { client, initialData: initialData === undefined ? undefined : { tree: initialData } })
  const { data: loaded, loading, reload: again } = load
  const { call, change } = useChange([client, key])
  const { forget } = call
  // One that is still running shows on every answer. One that is saved is part of the next answer.
  const [changes, setChanges] = useState<Change[]>([])
  const tree = useMemo(() => {
    const tree = loaded?.tree ?? null
    const shown = changes.filter((each) => each.client === client && each.key === key && (!each.savedOn || each.savedOn.loaded === loaded))
    return tree && shown.length > 0 ? { ...tree, items: shown.reduce((items, { update }) => update(items), tree.items) } : tree
  }, [loaded, changes, client, key])

  const latest = useRef({ loaded, loading })
  latest.current = { loaded, loading }
  const actions = useMemo(() => {
    const atOnce = <T>(update: Update, work: () => Promise<T>) => change(async () => {
      const { loaded, loading } = latest.current, own: Change = { update, client, key }
      setChanges((now) => [...now, own])
      try {
        const result = await work()
        const on = latest.current.loaded
        setChanges((now) => now.filter(({ savedOn }) => !savedOn || savedOn.loaded === on).map((each) => (each === own ? { ...own, savedOn: { loaded: on } } : each)))
        // An answer that was on its way can be from before this change.
        if (loading || latest.current.loading || latest.current.loaded !== loaded) again()
        return result
      } catch (reason) {
        // Only this one is taken back: others can have worked meanwhile.
        setChanges((now) => now.filter((each) => each !== own))
        throw reason
      }
    })
    const thenLoad = <T>(work: () => Promise<T>) => change(async () => {
      const row = await work()
      again()
      return row
    })
    return {
      addItem: (menuId: string, input: { label: string; target: MenuTarget; parentId?: string | null }) => thenLoad(() => client.addItem(menuId, input)),
      updateItem: (itemId: string, patch: { label?: string; target?: MenuTarget; openInNew?: boolean }) => thenLoad(() => client.updateItem(itemId, patch)),
      removeItem: (itemId: string) => atOnce((items) => removeNodeFromTree(items, itemId), () => client.removeItem(itemId)),
      moveItem: (itemId: string, input: { newParentId: string | null; newPosition: number }) =>
        atOnce((items) => applyMoveToTree(items, itemId, input.newParentId, input.newPosition), () => client.moveItem(itemId, input)),
      reorder: (menuId: string, parentId: string | null, orderedIds: string[]) =>
        atOnce((items) => applyReorderToTree(items, parentId, orderedIds), () => client.reorder(menuId, parentId, orderedIds)),
    }
  }, [client, key, change, again])

  const reload = useCallback(() => {
    forget()
    again()
  }, [forget, again])
  return { tree, loading, reload, pending: call.pending, ...actions, get error() { return call.error ?? load.error } }
}
