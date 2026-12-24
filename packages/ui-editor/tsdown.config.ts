import { readFile, writeFile } from 'node:fs/promises'
import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig({
  ...tsdownBase({
    entry: ['src/index.tsx'],
    neverBundle: [
      'react',
      'react-dom',
      '@tiptap/react',
      '@tiptap/core',
      '@tiptap/pm',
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
  // The editors need the browser, so a React Server Components app has to load them there.
  onSuccess: async () => {
    const code = await readFile('dist/index.js', 'utf8')
    if (!code.startsWith("'use client'")) await writeFile('dist/index.js', `'use client'\n${code}`)
  },
})
