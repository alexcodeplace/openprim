import { isOnScreen } from '@openprim/util/react'
import { useRef, useState } from 'react'
import type { ContentEntry, ContentVisibility, ContentWriteInput } from '@openprim/content'
import { RichTextEditor } from '@openprim/ui-editor'
import type { ContentClient } from './client.js'
import { useContentEntry } from './useContentEntry.js'

export interface ContentEditorFormProps {
  client: ContentClient
  /** Edit an existing entry, or `null` for a new one. The form goes on with the entry that it has created. For another new one, give it a new `key`. */
  entry: ContentEntry | null
  onSaved?: (entry: ContentEntry) => void
  className?: string
}

const VISIBILITY_OPTIONS: ContentVisibility[] = ['public', 'private', 'members']

export function ContentEditorForm(props: ContentEditorFormProps) {
  const id = props.entry?.id ?? null
  const created = useRef<string | null>(null)
  // Another entry gets a form of its own, so nothing of the old one is saved into it. The one that this form has created stays in it.
  const [form, setForm] = useState({ id, turn: 0 })
  if (form.id !== id) setForm({ id, turn: id !== null && id === created.current ? form.turn : form.turn + 1 })
  return <EntryForm key={form.turn} {...props} onCreated={(id) => { created.current = id }} />
}

function EntryForm({ client, entry: given, onSaved, onCreated, className }: ContentEditorFormProps & { onCreated(id: string): void }) {
  const { entry, pending: saving, error, save } = useContentEntry(client, given)
  const [title, setTitle] = useState(entry?.title ?? '')
  const [slug, setSlug] = useState(entry?.slug ?? '')
  const [type, setType] = useState(entry?.type ?? '')
  const [visibility, setVisibility] = useState<ContentVisibility>(entry?.visibility ?? 'public')
  const [body, setBody] = useState(entry?.body ?? '')

  function handleSave() {
    // The text of an entry with a password arrives empty for whoever may not read it. Then it stays as it is.
    const hidden = entry?.passwordProtected && entry.body === '' && /^(?:<p>(?:<br[^>]*>)?<\/p>)?$/.test(body)
    const values: Omit<ContentWriteInput, 'body'> = { type, slug, title, visibility }
    // Without a text, only what is there changes.
    save((hidden ? values : { ...values, body }) as ContentWriteInput).then((saved) => {
      if (!entry) onCreated(saved.id)
      onSaved?.(saved)
    }).catch((reason: unknown) => {
      // It stands below, unless the form is gone. Then the browser reports it.
      if (!isOnScreen(reason)) throw reason
    })
  }

  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault()
        handleSave()
      }}
    >
      <p>
        <label htmlFor="content-title">
          Title
          <input
            id="content-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
      </p>
      <p>
        <label htmlFor="content-slug">
          Slug
          <input id="content-slug" type="text" value={slug} onChange={(e) => setSlug(e.target.value)} />
        </label>
      </p>
      <p>
        <label htmlFor="content-type">
          Type
          <input id="content-type" type="text" value={type} disabled={entry !== null} onChange={(e) => setType(e.target.value)} />
        </label>
      </p>
      <p>
        <label htmlFor="content-visibility">
          Visibility
          <select
            id="content-visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as ContentVisibility)}
          >
            {VISIBILITY_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </p>
      <div>
        <label>
          Body
          <RichTextEditor value={body} onValueChange={setBody} aria-label="Content body" />
        </label>
      </div>
      {error ? <p role="alert">{error.message}</p> : null}
      <button type="submit" disabled={saving}>
        {saving ? 'Saving…' : 'Save'}
      </button>
    </form>
  )
}
