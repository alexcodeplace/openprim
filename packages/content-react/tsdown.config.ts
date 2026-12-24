import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

// `@openprim/content` is types-only at runtime. `@openprim/ui-editor` is a workspace dep.
// `react`/`react-dom` are peers. `@tiptap/*` are ui-editor peers — externalized
// so they are never bundled.
export default defineConfig(
  tsdownBase({
    entry: ['src/index.tsx'],
    neverBundle: [
      'react',
      'react-dom',
      '@openprim/content',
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
