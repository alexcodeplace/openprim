import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

// `@openprim/content` root is types-only at runtime; its pure `/privacy` subpath is a
// runtime import (externalized below, resolved from the consumer). `@openprim/ui-editor`
// is a workspace dep. `react`/`react-dom` are peers. `@tiptap/*` are ui-editor peers — externalized
// so they are never bundled.
export default defineConfig(
  tsdownBase({
    entry: ['src/index.tsx', 'src/consent.ts'],
    neverBundle: [
      'react',
      'react-dom',
      '@openprim/content',
      '@openprim/content/privacy',
      '@openprim/ui-editor',
      '@openprim/util',
      '@tiptap/react',
      '@tiptap/pm',
      '@tiptap/core',
      '@tiptap/extension-document',
      '@tiptap/extension-paragraph',
      '@tiptap/extension-text',
      '@tiptap/extension-history',
      '@tiptap/extension-bold',
      '@tiptap/extension-italic',
      '@tiptap/extension-heading',
      '@tiptap/extension-bullet-list',
      '@tiptap/extension-list-item',
      'tiptap-text-direction',
    ],
  }),
)
