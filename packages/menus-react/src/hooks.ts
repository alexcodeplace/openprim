import { useCall, useList, useLoad, type LoadOptions } from '@openprim/util/react'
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

function applyReorderToTree(
  items: MenuItemNode[],
  parentId: string | null,
  orderedIds: string[],
): MenuItemNode[] {
  if (parentId === null) {
    const byId = new Map(items.map((item) => [item.id, item]))
    return orderedIds.map((id, position) => {
      const node = byId.get(id)!
      return { ...node, position, parentId: null, depth: 0 }
    })
  }
  return items.map((item) => {
    if (item.id === parentId) {
      const byId = new Map(item.children.map((child) => [child.id, child]))
      const children = orderedIds.map((id, position) => {
        const node = byId.get(id)!
        return { ...node, position, parentId, depth: item.depth + 1 }
      })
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

/** `error` says why the last change failed, until the next change, or until `forget`. */
function useChange() {
  const { run, pending } = useCall((work: () => Promise<unknown>) => work())
  const [error, setError] = useState<Error | null>(null)
  const change = useCallback(<T>(work: () => Promise<T>) => run(async () => {
    setError(null)
    try {
      return await work()
    } catch (reason) {
      const failure = reason instanceof Error ? reason : new Error(String(reason))
      setError(failure)
      throw failure
    }
  }) as Promise<T>, [run])
  const forget = useCallback(() => setError(null), [])
  return { change, pending, error, forget }
}

/** All menus, and what can be done with them. When a change fails, the call throws, `error` says why, and the list is as before. */
export function useMenus(client: MenuClient, { initialData }: LoadOptions<MenuRow[]> = {}) {
  const { change, pending, error: notChanged, forget } = useChange()
  const { items, setItems, loading, error, reload } = useList(
    async () => {
      forget()
      return onePage(await client.listMenus())
    },
    [],
    { initialData: initialData && onePage(initialData) },
  )

  const latest = useRef(client)
  latest.current = client
  const actions = useMemo(() => {
    return {
      createMenu: (input: { key: string; label: string }) => change(async () => {
        const row = await latest.current.createMenu(input)
        setItems((menus) => [...menus, row])
        return row
      }),
      updateMenu: (menuId: string, patch: { label?: string }) => change(async () => {
        const row = await latest.current.updateMenu(menuId, patch)
        setItems((menus) => menus.map((menu) => (menu.id === menuId ? row : menu)))
        return row
      }),
      deleteMenu: (menuId: string) => change(async () => {
        let before: MenuRow[] = []
        setItems((menus) => {
          before = menus
          return menus.filter((menu) => menu.id !== menuId)
        })
        try {
          await latest.current.deleteMenu(menuId)
        } catch (reason) {
          setItems(() => before)
          throw reason
        }
      }),
    }
  }, [change, setItems])

  return { items, loading, error: error ?? notChanged, reload, pending, ...actions }
}

/** One menu with its entries, and what can be done with them. A change shows at once. When it fails, the call throws, `error` says why, and the menu is as before. */
export function useMenuTree(client: MenuClient, key: string, { initialData }: LoadOptions<MenuTree | null> = {}) {
  const { change, pending, error: notChanged, forget } = useChange()
  const { data, loading, error, reload } = useLoad(
    async () => {
      forget()
      return { key, tree: await client.getMenuTree(key) }
    },
    [key],
    { initialData: initialData === undefined ? undefined : { key, tree: initialData } },
  )
  // With another `key`, the old menu is gone at once. Nobody should change it by mistake.
  const loaded = data?.key === key ? data : undefined
  // A change here belongs to what the server sent before it. With another answer it is gone by itself.
  const [changed, setChanged] = useState<{ loaded: typeof loaded; tree: MenuTree | null } | null>(null)
  const tree = changed && changed.loaded === loaded ? changed.tree : (loaded?.tree ?? null)

  const latest = useRef({ client, loaded, tree })
  latest.current = { client, loaded, tree }
  const actions = useMemo(() => {
    const show = (next: MenuTree | null) => {
      latest.current.tree = next
      setChanged({ loaded: latest.current.loaded, tree: next })
    }
    const atOnce = <T>(update: (items: MenuItemNode[]) => MenuItemNode[], work: (client: MenuClient) => Promise<T>) => change(async () => {
      const { client, loaded, tree } = latest.current
      if (tree) show({ ...tree, items: update(tree.items) })
      try {
        return await work(client)
      } catch (reason) {
        if (latest.current.loaded === loaded) show(tree)
        throw reason
      }
    })
    return {
      addItem: (menuId: string, input: { label: string; target: MenuTarget; parentId?: string | null }) => change(async () => {
        const row = await latest.current.client.addItem(menuId, input)
        reload()
        return row
      }),
      updateItem: (itemId: string, patch: { label?: string; target?: MenuTarget; openInNew?: boolean }) => change(async () => {
        const row = await latest.current.client.updateItem(itemId, patch)
        reload()
        return row
      }),
      removeItem: (itemId: string) => atOnce((items) => removeNodeFromTree(items, itemId), (client) => client.removeItem(itemId)),
      moveItem: (itemId: string, input: { newParentId: string | null; newPosition: number }) =>
        atOnce((items) => applyMoveToTree(items, itemId, input.newParentId, input.newPosition), (client) => client.moveItem(itemId, input)),
      reorder: (menuId: string, parentId: string | null, orderedIds: string[]) =>
        atOnce((items) => applyReorderToTree(items, parentId, orderedIds), (client) => client.reorder(menuId, parentId, orderedIds)),
    }
  }, [change, reload])

  return { tree, loading: loading || (data !== undefined && !loaded && !error), error: error ?? notChanged, reload, pending, ...actions }
}
