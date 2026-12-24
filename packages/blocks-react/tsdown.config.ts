import { readFile, writeFile } from 'node:fs/promises'
import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

const ENTRIES = ['index', 'text/index', 'media/index', 'layout/index', 'table/index', 'embed/index', 'dynamic/index']

export default defineConfig({
  ...tsdownBase({
    entry: ENTRIES.map((entry) => `src/${entry}.ts`),
    neverBundle: [
      'react',
      'react-dom',
      '@openprim/blocks',
      '@openprim/ui-primitives',
      '@tiptap/core',
      '@tiptap/extension-table',
      '@tiptap/pm',
      '@tiptap/react',
      'temml',
    ],
  }),
  // The editor needs the browser, so a React Server Components app has to load it there.
  onSuccess: async () => {
    for (const entry of ENTRIES) {
      const path = `dist/${entry}.js`
      const code = await readFile(path, 'utf8')
      if (!code.startsWith("'use client'")) await writeFile(path, `'use client'\n${code}`)
    }
  },
})
