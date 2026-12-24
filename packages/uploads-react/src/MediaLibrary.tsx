import { type ChangeEvent, useRef } from 'react'
import type { MediaClient, MediaItem } from './client.js'
import { useMediaLibrary } from './useMediaLibrary.js'
import { useUpload } from './useUpload.js'

export interface MediaLibraryProps {
  client: MediaClient
  onSelect(item: MediaItem): void
  className?: string
  allowDelete?: boolean
}

export function MediaLibrary({ client, onSelect, className, allowDelete = true }: MediaLibraryProps) {
  const lib = useMediaLibrary(client)
  const up = useUpload(client)
  const inputRef = useRef<HTMLInputElement>(null)

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await up.upload(file)
      lib.reload()
    } catch {
      // `up.error` shows it below.
    } finally {
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  // The button goes away with its item. The keyboard goes on at the input, which is always there (WCAG 2.4.3), also when it failed.
  const goOn = () => inputRef.current?.focus()
  const onDelete = (key: string) => void lib.remove(key).then(goOn, goOn)

  return (
    <section
      aria-label="Media library"
      className={className}
      style={{ containerType: 'inline-size', minWidth: 0, maxWidth: '100%' }}
    >
      <div style={{ minWidth: 0, maxWidth: '100%' }}>
        <label style={{ display: 'grid', gap: 'var(--openprim-space-2, 0.5rem)', minWidth: 0, maxWidth: '100%' }}>
          <span>Upload image</span>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={onFile}
            disabled={up.pending}
            style={{ boxSizing: 'border-box', width: '100%', minWidth: 0, maxWidth: '100%' }}
          />
        </label>
        {up.error ? <p role="alert">{up.error.message}</p> : null}
      </div>

      {lib.error ? <p role="alert">{lib.error.message}</p> : null}

      {!lib.loading && !lib.error && !lib.hasMore && lib.items.length === 0 ? (
        <p>No media yet. Upload an image to begin.</p>
      ) : (
        <ul
          style={{
            display: 'grid',
            // container-query responsive: columns track the COMPONENT's width, not the viewport.
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(12cqi, 100%), 1fr))',
            gap: '0.75rem',
            listStyle: 'none',
            margin: 0,
            padding: 0,
          }}
        >
          {lib.items.map((item) => (
            <li key={item.key}>
              <button type="button" aria-label={`Select ${item.key}`} onClick={() => onSelect(item)} style={{ display: 'block', width: '100%', border: 'none', padding: 0, background: 'none', cursor: 'pointer' }}>
                <img src={item.url} alt="" width={item.width} height={item.height} style={{ width: '100%', height: 'auto', display: 'block' }} />
              </button>
              {allowDelete ? (
                <button type="button" aria-label={`Delete ${item.key}`} onClick={() => onDelete(item.key)}>
                  Delete
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {lib.hasMore ? (
        <button type="button" onClick={() => lib.loadMore()} disabled={lib.loadingMore}>
          Load more
        </button>
      ) : null}
    </section>
  )
}
