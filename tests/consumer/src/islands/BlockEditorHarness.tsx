import { BlockEditor, type BlockEditorHost, type BlockEditorPresets, type FileKind, type HostEmbed, type HostFile, type HostRecord, type RecordKind } from '@openprim/blocks-react'
import { dynamicBlocks } from '@openprim/blocks-react/dynamic'
import { embedBlocks } from '@openprim/blocks-react/embed'
import { layoutBlocks } from '@openprim/blocks-react/layout'
import { mediaBlocks } from '@openprim/blocks-react/media'
import { tableBlocks } from '@openprim/blocks-react/table'
import { textBlocks } from '@openprim/blocks-react/text'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

declare global {
  interface Window {
    /** For scripts that drive this page. */
    blockEditor?: {
      /** The content as the app would save it now. */
      get(): string
      /** Opens another content in a new editor, without undo from before. */
      set(content: string): void
    }
  }
}

const blocks = [...textBlocks(), ...mediaBlocks(), ...layoutBlocks(), ...tableBlocks(), ...embedBlocks(), ...dynamicBlocks()]

const sizesOf = (url: string) => [
  { name: 'thumbnail', title: 'Thumbnail', url: `${url}?size=thumbnail` },
  { name: 'large', title: 'Large', url: `${url}?size=large` },
  { name: 'full', title: 'Full size', url },
]

const FILES: Readonly<Record<FileKind, readonly HostFile[]>> = {
  image: [
    { id: 11, url: '/blocks-editor/lake.svg', name: 'lake.svg', alt: 'A lake', caption: 'The lake in the evening', width: 1200, height: 800, mimeType: 'image/svg+xml', page: 'https://example.com/lake', date: '2026-12-02T09:30:00Z', sizes: sizesOf('/blocks-editor/lake.svg') },
    { id: 12, url: '/blocks-editor/hill.svg', name: 'hill.svg', alt: 'A hill', width: 1200, height: 800, mimeType: 'image/svg+xml', page: 'https://example.com/hill', date: '2026-12-01T09:30:00Z', sizes: sizesOf('/blocks-editor/hill.svg') },
  ],
  audio: [
    { id: 21, url: 'https://example.com/rain.mp3', name: 'Rain', mimeType: 'audio/mpeg', artist: 'The Clouds', album: 'Weather', length: '3:05' },
    { id: 22, url: 'https://example.com/wind.mp3', name: 'Wind', mimeType: 'audio/mpeg', artist: 'The Clouds', album: 'Weather', length: '2:40' },
  ],
  video: [{ id: 31, url: 'https://example.com/waves.mp4', name: 'Waves', width: 1280, height: 720, mimeType: 'video/mp4' }],
  file: [{ id: 41, url: 'https://example.com/map.pdf', name: 'Map', mimeType: 'application/pdf' }],
}

const LINKS = [
  { id: 1, url: 'https://example.com/about', title: 'About us', kind: 'Page' },
  { id: 2, url: 'https://example.com/contact', title: 'Contact', kind: 'Page' },
  { id: 3, url: 'https://example.com/first-post', title: 'First post', kind: 'Post' },
]

const EMBEDS: Readonly<Record<string, HostEmbed>> = {
  'example.com': { provider: 'Example', type: 'rich', html: '<p>A note from example.com</p>' },
  'vimeo.com': { provider: 'Vimeo', type: 'video', html: '<p>A film from Vimeo</p>' },
  'youtube.com': { provider: 'YouTube', type: 'video', html: '<p>A film from YouTube</p>' },
}

const PATTERN = `<!-- wp:heading -->
<h2 class="wp-block-heading">Opening hours</h2>
<!-- /wp:heading -->

<!-- wp:paragraph -->
<p>Monday to Friday, 9 to 17.</p>
<!-- /wp:paragraph -->`

const ADDRESS = `<!-- wp:paragraph -->
<p>1 Lake Road</p>
<!-- /wp:paragraph -->`

const RECORDS: Readonly<Record<RecordKind, readonly HostRecord[]>> = {
  menu: [{ id: 71, title: 'Main menu' }, { id: 72, title: 'Links at the end' }],
  user: [{ id: 1, title: 'Ada' }, { id: 2, title: 'Grace' }],
  page: [{ id: 1, title: 'About us' }, { id: 2, title: 'Contact' }],
  term: [{ id: 81, title: 'News', about: 'news' }, { id: 82, title: 'Recipes', about: 'recipes' }],
  syncedPattern: [{ id: 61, title: 'Address' }],
  pattern: [{ id: 'shop/hours', title: 'Opening hours' }],
  templatePart: [{ id: 'header', title: 'Header', theme: 'shop', area: 'header' }, { id: 'footer', title: 'Footer', theme: 'shop', area: 'footer' }],
}

/** An app that has all its answers ready. */
const host: BlockEditorHost = {
  chooseFiles: async (kind, { multiple }) => (multiple ? FILES[kind] : FILES[kind].slice(0, 1)),
  uploadFile: async ({ name, type }) => ({ id: 51, url: `https://example.com/uploads/${encodeURIComponent(name)}`, name, mimeType: type }),
  findFile: async (id) => Object.values(FILES).flat().find((one) => one.id === id) ?? null,
  findLinks: async (words) => LINKS.filter(({ title }) => title.toLowerCase().includes(words.toLowerCase())),
  previewBlock: async ({ name }, { around }) => `<p>Preview of ${[...around.map((block) => block.name), name].join(' in ')}</p>`,
  previewEmbed: async (url) => EMBEDS[new URL(url).hostname.replace(/^www\./, '')] ?? null,
  findRecords: async (words, { kind, ids }) => RECORDS[kind].filter(({ id, title }) => (ids ? ids.includes(id) : title.toLowerCase().includes(words.toLowerCase()))),
  patterns: async () => [
    { key: 'hours', title: 'Opening hours', content: PATTERN },
    { key: 'address', title: 'Address', content: ADDRESS, id: 61, isSynced: true },
  ],
  savePattern: async ({ title, content, isSynced }) => ({ key: title, title, content, id: 62, isSynced }),
}

const presets: BlockEditorPresets = {
  colors: [
    { slug: 'contrast', name: 'Ink', value: 'oklch(0.25 0.02 250)' },
    { slug: 'accent-1', name: 'Sea', value: 'oklch(0.55 0.08 215)' },
    { slug: 'accent-2', name: 'Sand', value: 'oklch(0.9 0.05 85)' },
  ],
  gradients: [{ slug: 'evening', name: 'Evening', value: 'linear-gradient(135deg, oklch(0.55 0.08 215), oklch(0.9 0.05 85))' }],
  fontSizes: [
    { slug: 'small', name: 'Small', value: '0.875rem' },
    { slug: 'large', name: 'Large', value: '1.75rem' },
  ],
  fontFamilies: [{ slug: 'serif', name: 'Serif', value: 'Georgia, serif' }],
  spacing: [
    { slug: '20', name: 'Small', value: '0.5rem' },
    { slug: '50', name: 'Large', value: '2rem' },
  ],
  shadows: [{ slug: 'natural', name: 'Natural', value: '0 0.25rem 1rem oklch(0 0 0 / 0.2)' }],
}

export default function BlockEditorHarness() {
  const [text, setText] = useState({ content: '', count: 0 })
  const latest = useRef('')
  const change = (content: string) => {
    latest.current = content
    setText(({ count }) => ({ content, count }))
  }
  useEffect(() => {
    window.blockEditor = {
      get: () => latest.current,
      set(content) {
        latest.current = content
        flushSync(() => setText(({ count }) => ({ content, count: count + 1 })))
      },
    }
    return () => { delete window.blockEditor }
  }, [])
  return <BlockEditor key={text.count} aria-label="Text" value={text.content} onValueChange={change} blocks={blocks} host={host} presets={presets} />
}
