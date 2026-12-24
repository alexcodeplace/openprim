import { useCallback, useState, type FormEvent, type MouseEvent } from 'react'
import type { EntityTarget, MenuClient, MenuItemNode, MenuTarget } from './client.js'
import { useMenuTree } from './hooks.js'

export interface MenuEditorProps {
  /** `httpMenus('/api/admin/menus')`, or your own. */
  client: MenuClient
  menuKey: string
  availableTargets: EntityTarget[]
}

function findNode(items: MenuItemNode[], itemId: string): MenuItemNode | null {
  for (const item of items) {
    if (item.id === itemId) return item
    const found = findNode(item.children, itemId)
    if (found) return found
  }
  return null
}

function targetFromNode(item: MenuItemNode): string {
  if (item.targetKind === 'entity' && item.targetEntityType && item.targetEntityId) {
    return `entity:${item.targetEntityType}:${item.targetEntityId}`
  }
  return 'custom'
}

function parseTargetChoice(
  value: string,
  customUrl: string,
  availableTargets: EntityTarget[],
): MenuTarget {
  if (value === 'custom') {
    return { kind: 'url', url: customUrl }
  }
  if (value.startsWith('entity:')) {
    const [, entityType, entityId] = value.split(':')
    if (entityType && entityId) {
      return { kind: 'entity', entityType, entityId }
    }
  }
  const match = availableTargets.find((t) => `entity:${t.entityType}:${t.entityId}` === value)
  if (match) {
    return { kind: 'entity', entityType: match.entityType, entityId: match.entityId }
  }
  return { kind: 'url', url: customUrl }
}

type TreeActions = {
  menuId: string
  reorder: (menuId: string, parentId: string | null, orderedIds: string[]) => Promise<void>
  moveItem: (
    itemId: string,
    input: { newParentId: string | null; newPosition: number },
  ) => Promise<unknown>
  removeItem: (itemId: string) => Promise<void>
  updateItem: (
    itemId: string,
    patch: { label?: string; target?: MenuTarget; openInNew?: boolean },
  ) => Promise<unknown>
}

function MenuTreeItem({
  item,
  siblings,
  index,
  availableTargets,
  actions,
  allItems,
}: {
  item: MenuItemNode
  siblings: MenuItemNode[]
  index: number
  availableTargets: EntityTarget[]
  actions: TreeActions
  allItems: MenuItemNode[]
}) {
  const [label, setLabel] = useState(item.label)
  const [targetChoice, setTargetChoice] = useState(targetFromNode(item))
  const [customUrl, setCustomUrl] = useState(item.url ?? '')

  // The fields follow the server, or leaving one would write an older text over the new one. Here and not in an effect, which runs only
  // after the row has shown its new name beside the old text.
  const savedChoice = targetFromNode(item)
  const savedUrl = item.url ?? ''
  const [saved, setSaved] = useState({ label: item.label, choice: savedChoice, url: savedUrl })
  if (saved.label !== item.label || saved.choice !== savedChoice || saved.url !== savedUrl) {
    setSaved({ label: item.label, choice: savedChoice, url: savedUrl })
    if (saved.label !== item.label) setLabel(item.label)
    if (saved.choice !== savedChoice || saved.url !== savedUrl) {
      setTargetChoice(savedChoice)
      setCustomUrl(savedUrl)
    }
  }

  const commitLabel = useCallback(() => {
    if (label !== item.label) void actions.updateItem(item.id, { label })
  }, [actions, item.id, item.label, label])

  const commitTarget = useCallback(
    (nextChoice: string, nextUrl: string) => {
      void actions.updateItem(item.id, { target: parseTargetChoice(nextChoice, nextUrl, availableTargets) })
    },
    [actions, availableTargets, item.id],
  )

  const handleMoveUp = useCallback(() => {
    if (index === 0) return
    const orderedIds = siblings.map((s) => s.id)
    ;[orderedIds[index - 1], orderedIds[index]] = [orderedIds[index]!, orderedIds[index - 1]!]
    void actions.reorder(actions.menuId, item.parentId, orderedIds)
  }, [actions, index, item.parentId, siblings])

  const handleMoveDown = useCallback(() => {
    if (index >= siblings.length - 1) return
    const orderedIds = siblings.map((s) => s.id)
    ;[orderedIds[index], orderedIds[index + 1]] = [orderedIds[index + 1]!, orderedIds[index]!]
    void actions.reorder(actions.menuId, item.parentId, orderedIds)
  }, [actions, index, item.parentId, siblings])

  const handleIndent = useCallback(() => {
    if (index === 0) return
    const prev = siblings[index - 1]!
    void actions.moveItem(item.id, { newParentId: prev.id, newPosition: prev.children.length })
  }, [actions, index, item.id, siblings])

  const handleOutdent = useCallback(() => {
    if (item.parentId === null) return
    const parent = findNode(allItems, item.parentId)
    if (!parent) return
    void actions.moveItem(item.id, { newParentId: parent.parentId, newPosition: parent.position + 1 })
  }, [actions, allItems, item.id, item.parentId])

  const handleRemove = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    // This button goes away with its item. The keyboard goes on at the next one, the one before, the one around it, or the field for a new one.
    const row = event.currentTarget.closest('li')
    const place = row?.nextElementSibling ?? row?.previousElementSibling ?? row?.parentElement?.closest('li')
    const field = place?.querySelector<HTMLElement>('.menus-editor__label') ?? row?.closest('.menus-editor')?.querySelector<HTMLElement>('.menus-editor__new-label')
    field?.focus()
    void actions.removeItem(item.id)
  }, [actions, item.id])

  return (
    <li
      role="treeitem"
      aria-expanded={item.children.length > 0 ? true : undefined}
      className="menus-editor__item"
    >
      <input
        type="text"
        aria-label={item.label}
        value={label}
        className="menus-editor__label"
        onChange={(e) => setLabel(e.target.value)}
        onBlur={commitLabel}
      />
      <select
        aria-label={`${item.label} target`}
        value={targetChoice}
        className="menus-editor__target"
        onChange={(e) => {
          const next = e.target.value
          setTargetChoice(next)
          commitTarget(next, customUrl)
        }}
      >
        <option value="custom">Custom URL</option>
        {availableTargets.map((target) => (
          <option
            key={`${target.entityType}:${target.entityId}`}
            value={`entity:${target.entityType}:${target.entityId}`}
          >
            {target.label}
          </option>
        ))}
      </select>
      <input
        type="text"
        aria-label={`${item.label} custom URL`}
        value={customUrl}
        className="menus-editor__url"
        onChange={(e) => setCustomUrl(e.target.value)}
        onBlur={() => {
          if (customUrl !== savedUrl) commitTarget(targetChoice, customUrl)
        }}
      />
      <button
        type="button"
        aria-label={`Move up: ${item.label}`}
        aria-disabled={index === 0}
        onClick={handleMoveUp}
      >
        Move up
      </button>
      <button
        type="button"
        aria-label={`Move down: ${item.label}`}
        aria-disabled={index === siblings.length - 1}
        onClick={handleMoveDown}
      >
        Move down
      </button>
      <button
        type="button"
        aria-label={`Indent ${item.label}`}
        aria-disabled={index === 0}
        onClick={handleIndent}
      >
        Indent
      </button>
      <button
        type="button"
        aria-label={`Outdent ${item.label}`}
        aria-disabled={item.parentId === null}
        onClick={handleOutdent}
      >
        Outdent
      </button>
      <button
        type="button"
        aria-label={`Remove ${item.label}`}
        onClick={handleRemove}
      >
        Remove
      </button>
      {item.children.length > 0 ? (
        <ul role="group" className="menus-editor__children">
          {item.children.map((child, childIndex) => (
            <MenuTreeItem
              key={child.id}
              item={child}
              siblings={item.children}
              index={childIndex}
              availableTargets={availableTargets}
              actions={actions}
              allItems={allItems}
            />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

function MenuTreeList({
  items,
  availableTargets,
  actions,
  rootItems,
}: {
  items: MenuItemNode[]
  availableTargets: EntityTarget[]
  actions: TreeActions
  rootItems: MenuItemNode[]
}) {
  return (
    <>
      {items.map((item, index) => (
        <MenuTreeItem
          key={item.id}
          item={item}
          siblings={items}
          index={index}
          availableTargets={availableTargets}
          actions={actions}
          allItems={rootItems}
        />
      ))}
    </>
  )
}

export function MenuEditor({ client, menuKey, availableTargets }: MenuEditorProps) {
  const { tree, loading, error, addItem, updateItem, removeItem, moveItem, reorder } =
    useMenuTree(client, menuKey)
  const [newLabel, setNewLabel] = useState('')
  const [newTargetChoice, setNewTargetChoice] = useState('custom')
  const [newCustomUrl, setNewCustomUrl] = useState('')
  const [adding, setAdding] = useState(false)

  const actions: TreeActions = {
    menuId: tree?.menu.id ?? '',
    reorder,
    moveItem,
    removeItem,
    updateItem,
  }

  async function handleAddItem(event: FormEvent) {
    event.preventDefault()
    if (!tree || !newLabel.trim() || adding) return
    setAdding(true)
    try {
      await addItem(tree.menu.id, {
        label: newLabel.trim(),
        target: parseTargetChoice(newTargetChoice, newCustomUrl, availableTargets),
        parentId: null,
      })
      setNewLabel('')
      setNewCustomUrl('')
      setNewTargetChoice('custom')
    } catch {
      // useMenuTree exposes the error in its alert.
    } finally {
      setAdding(false)
    }
  }

  // A menu that loads again stays where it is, and so does the keyboard.
  if (!tree) {
    if (loading) return <p className="menus-editor__loading">Loading menu…</p>
    return <p role={error ? 'alert' : undefined} className="menus-editor__empty">{error?.message ?? 'No menu.'}</p>
  }

  return (
    <div className="menus-editor" style={{ containerType: 'inline-size' }}>
      {error ? (
        <div role="alert" tabIndex={0} className="menus-editor__error">
          {error.message}
        </div>
      ) : null}
      <ul role="tree" className="menus-editor__tree">
        <MenuTreeList
          items={tree.items}
          availableTargets={availableTargets}
          actions={actions}
          rootItems={tree.items}
        />
      </ul>
      <form className="menus-editor__add" onSubmit={(event) => void handleAddItem(event)}>
        <input
          type="text"
          aria-label="New item label"
          disabled={adding}
          value={newLabel}
          className="menus-editor__new-label"
          onChange={(e) => setNewLabel(e.target.value)}
        />
        <select
          aria-label="New item target"
          disabled={adding}
          value={newTargetChoice}
          className="menus-editor__new-target"
          onChange={(e) => setNewTargetChoice(e.target.value)}
        >
          <option value="custom">Custom URL</option>
          {availableTargets.map((target) => (
            <option
              key={`new-${target.entityType}:${target.entityId}`}
              value={`entity:${target.entityType}:${target.entityId}`}
            >
              {target.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          aria-label="New item custom URL"
          disabled={adding}
          value={newCustomUrl}
          className="menus-editor__new-url"
          onChange={(e) => setNewCustomUrl(e.target.value)}
        />
        <button type="submit" disabled={adding} className="menus-editor__add-button">
          Add menu item
        </button>
      </form>
    </div>
  )
}
