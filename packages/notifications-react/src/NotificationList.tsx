import { useRef, type ReactNode } from 'react'
import { DataList } from '@openprim/ui-primitives/radix'
import { useNotifications } from './useNotifications.js'
import type { NotificationClient } from './client.js'

export interface NotificationListProps {
  client: NotificationClient
  emptyState?: ReactNode
}

export function NotificationList({ client, emptyState }: NotificationListProps) {
  const { items, loading, error, markRead, hasMore, loadMore, reload } = useNotifications(client)
  const box = useRef<HTMLDivElement>(null)

  if (items.length === 0 && error) {
    return (
      <div ref={box} tabIndex={-1}>
        <p role="alert">Your notifications couldn't be loaded.</p>
        <button
          type="button"
          onClick={() => {
            // This button goes away. The box stays, also around the list, so the keyboard goes on from here.
            box.current?.focus()
            reload()
          }}
        >
          Try again
        </button>
      </div>
    )
  }

  if (items.length === 0 && !loading) {
    return <>{emptyState ?? null}</>
  }

  return (
    <div ref={box} tabIndex={-1}>
      {error ? <p role="alert">That didn't work. Please try again.</p> : null}
      <div aria-live="polite">
        <DataList
          items={items.map((item) => ({
            term: item.title,
            value: (
              <>
                {item.body ? <span>{item.body}</span> : null}
                <button
                  type="button"
                  aria-label={`Mark read: ${item.title}`}
                  // `error` has the reason when it fails.
                  onClick={() => void markRead([item.id]).catch(() => {})}
                >
                  Mark read
                </button>
              </>
            ),
          }))}
        />
        {hasMore ? (
          <button type="button" onClick={() => void loadMore()}>
            Load more
          </button>
        ) : null}
      </div>
    </div>
  )
}
