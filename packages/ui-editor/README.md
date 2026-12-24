# @openprim/ui-editor

A WYSIWYG editor component for React, built on Tiptap. It has bold, italic, headings, bullet lists and undo, works from left to right and from right to left, and gives you HTML.

More on the package page: [openprim.net/packages/ui-editor](https://openprim.net/packages/ui-editor)

```sh
npm install @openprim/ui-editor @openprim/ui-primitives react react-dom tailwindcss
```

The editor takes its colors and sizes from `@openprim/ui-primitives`. In the CSS file of your app:

```css
@import 'tailwindcss';
@import '@openprim/ui-primitives/styles.css';
@import '@openprim/ui-editor/styles.css';
```

```tsx
import { useState } from 'react'
import { RichTextEditor } from '@openprim/ui-editor'

export function BodyField() {
  const [html, setHtml] = useState('<p>Hello</p>')
  return <RichTextEditor value={html} onValueChange={setHtml} aria-label="Body" />
}
```

npm installs the Tiptap packages for you. With another package manager, add the peers listed in `package.json`.

You get bold, italic, two heading levels, bullet lists, undo, and left-to-right or right-to-left text. Pass `extensions` to change the set, and `renderToolbar` for your own toolbar. The value is HTML from the browser, so sanitize it on your server before you store or show it.

Both editors take `texts` for the words on and around their buttons, for example `texts={{ bold: 'Fett', italic: 'Kursiv' }}`.

`EditorWidget` is the same editor with a preview, and a place for your own picture chooser. Pass it as `media`.
