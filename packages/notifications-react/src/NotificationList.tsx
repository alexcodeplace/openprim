import type { ReactNode } from 'react'
import { DataList } from '@openprim/ui-primitives/radix'
import { useNotifications } from './useNotifications.js'
import type { NotificationClient } from './client.js'

export interface NotificationListProps {
  client: NotificationClient
  emptyState?: ReactNode
}

export function NotificationList({ client, emptyState }: NotificationListProps) {
  const { items, loading, error, markRead, hasMore, loadMore, reload } = useNotifications(client)

  if (items.length === 0 && error) {
    return (
      <div>
        <p role="alert">Your notifications couldn't be loaded.</p>
        <button type="button" onClick={reload}>
          Try again
        </button>
      </div>
    )
  }

  if (items.length === 0 && !loading) {
    return <>{emptyState ?? null}</>
  }

  return (
    <div aria-live="polite">
      {error ? <p role="alert">That didn't work. Please try again.</p> : null}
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
  )
}
