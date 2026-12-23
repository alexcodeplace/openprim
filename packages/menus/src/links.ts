import type { MenusDb } from './db.js'
import type { MenuItemNode } from './model.js'
import { getMenuTree } from './read.js'
import { assertAllowedMenuUrl } from './url-scheme.js'

export interface MenuLink {
  label: string
  href: string
  openInNew: boolean
  children: MenuLink[]
}

/** The addresses of your records, by id. Leave out what a visitor may not open. It is asked once for each entity type. */
export type AddressesOf = (entityType: string, ids: string[]) => Promise<ReadonlyMap<string, string>>

/**
 * A menu as links, ready to show, or null when there is no menu with this key. An item that leads nowhere is left out, with
 * the items under it.
 */
export async function menuLinks(db: MenusDb, key: string, addressesOf?: AddressesOf): Promise<MenuLink[] | null> {
  const tree = await getMenuTree(db, key)
  if (!tree) return null

  const ids = new Map<string, Set<string>>()
  const collect = (nodes: readonly MenuItemNode[]) => {
    for (const { targetEntityType: type, targetEntityId: id, children } of nodes) {
      if (type && id) ids.set(type, (ids.get(type) ?? new Set()).add(id))
      collect(children)
    }
  }
  collect(tree.items)
  const addresses = new Map(addressesOf
    ? await Promise.all([...ids].map(async ([type, set]) => [type, await addressesOf(type, [...set])] as const))
    : [])

  const hrefOf = (node: MenuItemNode) =>
    node.targetKind === 'url' ? allowedUrl(node.url) : addresses.get(node.targetEntityType ?? '')?.get(node.targetEntityId ?? '')
  const linksOf = (nodes: readonly MenuItemNode[]): MenuLink[] => nodes.flatMap((node) => {
    const href = hrefOf(node)
    return href ? [{ label: node.label, href, openInNew: node.openInNew, children: linksOf(node.children) }] : []
  })
  return linksOf(tree.items)
}

function allowedUrl(url: string | null): string | undefined {
  try {
    return url ? assertAllowedMenuUrl(url) : undefined
  } catch {
    return undefined
  }
}
