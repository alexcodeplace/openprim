# @openprim/blocks-react

A visual block editor for React. It reads and saves the block content of WordPress, so a text can go from one to the other and back.

More on the package page: [openprim.net/packages/blocks-react](https://openprim.net/packages/blocks-react)

```sh
npm install @openprim/blocks-react react react-dom tailwindcss
```

The editor takes its colors and sizes from `@openprim/ui-primitives`. In the CSS file of your app:

```css
@import 'tailwindcss';
@import '@openprim/ui-primitives/styles.css';
@import '@openprim/blocks-react/styles.css';
```

```tsx
import { useState } from 'react'
import { BlockEditor } from '@openprim/blocks-react'
import { textBlocks } from '@openprim/blocks-react/text'
import { mediaBlocks } from '@openprim/blocks-react/media'

const blocks = [...textBlocks(), ...mediaBlocks()]

export function BodyField({ saved }: { saved: string }) {
  const [content, setContent] = useState(saved)
  return <BlockEditor value={content} onValueChange={setContent} blocks={blocks} aria-label="Text" />
}
```

npm installs the Tiptap packages for you. With another package manager, add the peers listed in `package.json`.

## What it keeps

- A text that nobody edits comes back as the same characters.
- A block that no type in `blocks` can open stays as it is. People can move it, copy it, delete it and edit its code.
- Tags inside a line that the toolbar does not know stay, too.

## What your app has to do for safety

- The editor does not clean what it saves. Do that on your server, with `cleanBlocks` of `@openprim/blocks`. Scripts are gone only from what people paste from other pages, not from what they write as code. An HTML block with a script loses it on the way from another window.
- The answer of `previewBlock` goes into the page of the editor as it is. Clean it, and escape the settings of the block in it.
- `previewEmbed` is asked for every `http` and `https` address of an embed as soon as a text opens. When your server fetches it, keep it away from addresses in your own network.
- `uploadFile` gets any file that somebody drops. Check on your server what it is. An SVG or HTML file that opens at the address of your app can run scripts there.

## Blocks

Every group has a path of its own, so your app loads only what it uses: `/text`, `/media`, `/layout`, `/table`, `/embed` and `/dynamic`.

`textBlocks()` has paragraphs, headings, lists, quotes, pull quotes, code, text with its spaces, poems, texts that open, formulas and the place of the footnotes. A formula that defines commands of its own, as with `\def`, is kept but not drawn. Your own words go in as `textBlocks({ paragraph: 'Absatz' })`. The notes of a text are not in its content, so new footnotes are not made here.

`mediaBlocks()` has images, galleries, audio, video, files, covers, media with text beside it, icons and playlists. A file comes from an upload, from the library of your app or from an address, and an address can only be `http`, `https` or relative. A picture that the saved content has as `data:` stays, when it is a bitmap. The icons are our own drawings under the licence of the package, in `iconPictures` of `@openprim/blocks/media`. A WordPress site has drawings of its own for the names that start with `core/`, and shows nothing for the few that start with `openprim/`. A cover also takes the address of a video on YouTube, Vimeo, TikTok, VideoPress, Animoto or WordPress.tv. The editor does not play it, and your server makes the player for the page.

`dynamicBlocks()` has what the server fills: titles, dates, pictures and authors of posts, lists of posts, categories and tags, comments, menus, archives and more. The content has only the settings of these blocks, so the editor shows what `previewBlock` answers. In a list of posts people design one post and see it with the first one. In an editor for templates, `dynamicBlocks({}, { isTemplate: true })` also offers the content of the post outside of a list.

`tableBlocks()` has tables and buttons. A new table asks how many rows and columns it should have. In a table, `Tab` goes to the next cell and adds a row behind the last one, `Enter` makes a new line in the cell, and `Shift` with an arrow selects several cells. A table from a web page or a spreadsheet can be pasted as a new table, or into the cells of another one. A button leads only to pages, mail addresses and phone numbers.

| Typed at the start of a line | What it becomes |
| --- | --- |
| `#` to `######` and a space | A heading |
| `-` or `*` and a space | A bulleted list |
| `1.` or `1)` and a space | A numbered list |
| `>` and a space | A quote |
| ```` ``` ```` | Code |
| `---` in an empty line | A line, with `layoutBlocks()` |

`Backspace` right after it brings back what was typed. `Tab` and `Shift` + `Tab` before the first letter of a list item move it in and out.

`layoutBlocks()` has groups, rows, stacks, grids, columns, lines, space, the place where the beginning of a post ends, page breaks, accordions and tabs. They ask your app for nothing.

`embedBlocks()` has films, songs and posts from other sites, HTML of your own and shortcodes. An address that somebody pastes alone into an empty line becomes an embed when `previewEmbed` knows it, and stays a link otherwise. Pass on the name, the type and the HTML of the service as they are, because the saved classes come from them. A photo comes without HTML, so make an `<img>` of its address. A post of a WordPress site gets the type `wp-embed`. Without `previewEmbed` an embed shows its address as a link.

Previews stand in a frame with `sandbox`. The scripts of a service run there without access to your app. The preview of a block with HTML runs no script and loads nothing from other addresses, so pictures and frames in it are only on the page. When your app sends a `Content-Security-Policy`, let `frame-src` have the services you use.

## What your app answers

Pass `host` for everything that needs your app. A block that needs an answer you left out is not in the list of blocks.

| Function | What it is for |
| --- | --- |
| `chooseFiles`, `uploadFile` | Pictures and other files, also when somebody drops or pastes them. Without them, the media blocks still take an address |
| `findFile` | What the app knows about a file by its id. With it, people can choose another size of a picture, link to the page of a file, and sort a gallery by date or name |
| `findLinks` | Pages to link to |
| `findRecords` | Menus, users, pages, terms, patterns and template parts that a block names. Without it, people type their number or short name |
| `previewBlock`, `previewEmbed` | What the page will show for blocks that the server fills, and for addresses from other sites. For a block in a loop, `around` says which loop it is |
| `patterns` | Ready-made groups of blocks |
| `savePattern` | Keeps selected blocks as a new pattern. A synced one needs an `id` in the answer |

`presets` has the colors, sizes and fonts of your theme. `texts` has every word of the editor, for example `texts={{ addBlock: 'Block hinzufügen' }}`.

## Keys

| Keys | What they do |
| --- | --- |
| `Shift` + `Alt` + `H` | List of all keys |
| `/` in an empty line | List of blocks |
| `[[` | Link to a page of your app |
| `Alt` + `F10`, or `Shift` + `Tab` | To the tools of the block. `Escape` comes back |
| `Escape` | Leaves the text. `Enter` or `Escape` comes back to the same place |
| `Shift` + `Alt` + `N` or `P` | To the next part of the editor, or the one before |
| `Shift` + `Alt` + `O` | Overview of the blocks |
| `Ctrl` + `Shift` + `,` | Settings |
| `Ctrl` + `Shift` + `Alt` + `M` | Code of the text, and back |
| `Shift` + arrows | Marks letters, also over several blocks |
| `Ctrl` + `A` | Selects the text, then the blocks beside it, then what is around them |
| `Ctrl` + `Shift` + `Alt` + `T` or `Y` | Moves the block up or down |
| `Ctrl` + `G` | Groups several blocks |
| `Ctrl` + `Alt` + `V` | Pastes the look of a copied block |
| `Ctrl` + `Alt` + `R` | Renames the block |
| `Ctrl` + `Shift` + `H` | Hides the block |
| `Shift` + `Alt` + `1` to `6`, `0` | Heading of this level, plain text |
| `Ctrl` + `Shift` + `D` | Duplicates the block |
| `Ctrl` + `Alt` + `T` or `Y` | Adds a block before or after |
| `Shift` + `Alt` + `Z` | Deletes the block |
| `Ctrl` + `B`, `I`, `U`, `K` | Bold, italic, underline, link |
| `Ctrl` + `Shift` + `K` | Removes the link |
| `Shift` + `Alt` + `D` or `X` | Strikethrough, inline code |

On a Mac, `Cmd` takes the place of `Ctrl`. `Ctrl` + `S` is free for your app.

A block that is locked in WordPress cannot be moved or deleted here either.
