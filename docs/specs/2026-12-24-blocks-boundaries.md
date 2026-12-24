# Blocks: content that WordPress can read, and an editor for it

`@openprim/blocks` reads and writes texts made of blocks, in the format that WordPress saves. `@openprim/blocks-react` is a visual editor for them. Both are Apache 2.0.

## Why

A site that moves away from WordPress, or works next to it, has texts in the block format. An editor that only knows HTML drops the markers and with them the columns, buttons and settings. These packages keep them, in both directions.

## Rules for the code

- Written from public documentation and from what WordPress does and saves. NEVER open, copy or depend on the Gutenberg repository or an `@wordpress/*` package. Their licence does not fit this repository.
- Names of blocks, attributes and CSS classes in saved content are the same as in WordPress, because they are the format. Icons, styling and words of the editor are our own.
- Tiptap: single extensions and `@tiptap/pm/<part>` only. NEVER `@tiptap/starter-kit` or another bundle. Tables: `@tiptap/extension-table/table`, `/row`, `/cell` and `/header`.

## Not part of it

- Running block plugins of WordPress. Their blocks are kept as they are.
- Storing texts, rights, media files and the page around the text. The app has those.
- Cleaning HTML. The app passes its own function to `cleanBlocks`.

## `@openprim/blocks`

No React, no DOM, no Node. It runs in a Worker.

| Call | Result |
| --- | --- |
| `readBlocks(content)` | `Block[]`. Never throws: what is not a block is a `Block` with `name: null` |
| `writeBlocks(blocks)` | The content |
| `changeBlock(block, change)` | The block with other attributes, parts or children, and without the markers that no longer fit |
| `openBlock(type, block)` | `BlockContent`, or `null` when this type would not write the same block again |
| `closeBlock(type, content, block?)` | A `Block`. With `block`, what did not change keeps its exact text |
| `cleanBlocks(content, clean)` | The content with the markup of every block cleaned by the app, and the markers in place |
| `renderBlocks(content, { dynamic })` | A promise of the HTML for the page, without markers. `dynamic(block)` is asked for every block and may answer later. `null` shows what the content has |

1. `writeBlocks(readBlocks(content)) === content`, for every text, broken ones included.
2. A block keeps its markers as they were read (`open`, `close`), so a change inside it does not rewrite them.
3. An attribute nobody knows stays, in its place.
4. A type only opens a block it can write again. `openBlock` proves it: it writes what it read and compares. Differences in white space between tags, the order of attributes, classes and style declarations, the slash of a void tag, the way an attribute is escaped, `0` or `0px` and the quotes in `url()` do not count. Neither does a default that is written down, or an anchor that only the markup has, as in older texts. Classes that only the outer tag has are in `className`, as in WordPress, and stay out of the marker until somebody changes the classes. A type can also know the markup of older versions (`readOlder`), such as a list without a block for each item. That block opens with the values and children of today, stays as it is until somebody changes it, and is then written in the way of today. A marker with a name from before, such as `core-embed/youtube`, is read as `core/embed`, with what the name says about the service filled in. As in WordPress, it opens only when the name is one of `embedServices` and the classes in the markup name the service, too. It stays as it is until somebody changes something in it.
5. `cleanBlocks` never lets the app's function see a marker, and never puts back what it took out. It hands over the markup of a block in one piece, with a word in the place of each child. A child comes back where its word still stands as text, and is gone otherwise. In a drawing (`svg`, `math`) and in a `select` it is gone, too, because a browser reads the same tags in another way there. What the function gives back never becomes a marker, and no text becomes a tag when the markers are gone. What a marker says is data: `renderBlocks` escapes it, and `src/supports` leaves out a style value that would go on after its declaration.

6. A marker ends at the first `-->`, as in a browser. A comment that a browser ends earlier, at `--!>`, is text. So is an end with nothing open. A block without an end goes on to the end of the block around it. An end with a name that is not open ends the last block.
7. `writeBlocks` adds nothing between blocks. The empty line that usually stands there is a `Block` with `name: null`, and whoever puts a new block in adds it.
8. The layout of a block stands only in its marker, so `renderBlocks` adds the classes for it (`is-layout-flex`, `is-content-justification-center` and so on). It leaves out a block that somebody has hidden (`metadata.blockVisibility: false`), and marks one that is hidden on some screens with the classes that WordPress uses, such as `wp-block-hidden-mobile`. It knows how the children of the blocks of WordPress stand when the marker does not say it, as in columns and covers. It writes no styles: hiding by these classes, the space between children, own widths and colors of links are up to the page.

Settings that many blocks share (alignment, anchor, label for screen readers, own class, colors, letters, space, border, layout) are read and written in one place, `src/supports`. A type lists the ones it has.

### How a type reads and writes

`src/html` has what a type needs for markup, and `src/supports` for the shared settings:

```ts
export const quote: BlockType = {
  name: 'core/quote',
  group: 'text',
  defaults: {},
  fields: ['citation'],
  supports: ['anchor', 'className', 'color', 'layout'],
  children: 'any',
  read(block) {
    const quote = onlyElement(readMarkup(block.parts)) // null for markup that a browser would repair
    if (quote?.name !== 'blockquote') return null
    const cite = quote.nodes.find((node) => node.kind === 'element')
    return {
      values: readSupports(this.supports, block.attributes, quote),
      fields: { citation: cite?.inner ?? '' }, // the exact text
      children: block.children,
    }
  },
  write({ values, fields, children }) {
    return {
      attributes: values, // or markerValues(values, ['names', 'that only the markup says'])
      parts: toParts(
        openTag('blockquote', writeSupports(this.supports, values, { class: 'wp-block-quote' })),
        childPlaces(children.length),
        fields.citation ? element('cite', {}, fields.citation) : '',
        closeTag('blockquote'),
      ),
    }
  },
}
```

- `values` has the names and the shape of the marker, so `style.color.text` stays there. What only the markup says gets a name of its own, and goes to `markerValues` as a name to leave out.
- `openBlock` gives the values as the content has them, without the defaults. `write` gets the defaults, too, and `closeBlock` leaves them out of the marker.
- `order` has the names of a type's own attributes in the order in which WordPress writes them, and the shared ones come behind. `closeBlock` then writes a new or changed marker in this order. Without it, a new block has the order of its values, and an old one keeps its own.
- `core/html` and `core/shortcode` are one text. Blocks between their markers are a part of that text, with their markers.
- What is HTML in a block comes from its markup, and never from its marker alone, because nobody cleaned it there. So `core/html`, `core/shortcode` and `core/playlist` stay closed when only the marker has their text. The blocks that are nothing but a marker have their texts there, and the app cleans those when it draws them.
- `tagName` of a group, a cover or a loop counts only when it names an element for a box (`boxTag` in `src/text/settings.ts`). For any other name, such as `script`, the type writes a `div`.
- Markup that is nested more than 100 deep stays closed.
- A type does not check its own work, compare, or keep attributes in order. `openBlock` and `closeBlock` do. They also add the line breaks next to the markers when `parts` has none. A type in which such a line break is part of the text writes it.
- Older texts keep the alignment of the text in `textAlign`, which the setting knows, and a paragraph kept it in `align`. There `readOlder` moves it to `style.typography.textAlign`, as WordPress does.
- `alignments` says which places a type offers, such as only wide and full. Another one in `align` stays in the marker, without a class.
- `parents` names the blocks that a block stands in directly, such as the list of an item. `ancestors` names the ones that are somewhere around it, such as the loop around the title of a post. The editor offers it only there.
- `colors` says what can have a color in it: the words, the background, a gradient, links. Without it that is all of them. Other colors in the content are still written and shown. A menu (`core/navigation`) does not have the setting `color`, because its own colors stand in `customTextColor` and `customBackgroundColor`, and never in `style`.
- `sizes` says which sizes a type offers. Without it they are the least width and the least height, and with an empty list the block has settings of its own for them. Every other size in `style.dimensions` is still written and shown.
- `readOlder` gives `null` when the markup has something that would get lost. A paragraph with a table or another box in it opens, and the box stays in its text in one piece.
- A type that shows some settings on another element than the outer one calls `writeSupports` for each, with the settings that belong there.
- The address of a picture, a film or a file may only be http, https or relative (`mediaAddress` in `@openprim/blocks/media`). A block with another one stays closed, and none is written. A picture may also stand in its address, as `data:` with a bitmap in base64, but never as SVG or HTML (`pictureAddress`). The link around a picture follows the rule for buttons below (`linkAddress`).
- An audio or video block keeps attributes that it does not know, and the words for browsers that cannot play it, in `otherAttributes` and `otherMarkup`. These values stand only in the markup, and the editor never draws them. With a script, an `on…` attribute, `srcdoc` or an address that could run something in them, the block stays closed.
- A cover with a video from another site (`backgroundType: "embed-video"`) has only the address of it in its markup, and the app makes a player of it. With any other markup in its place the cover stays closed.
- The address of a button, a menu link, a profile, a page in a list or a feed may be http, https, mailto, tel, sms or relative (`isButtonAddress` in `@openprim/blocks/table`). With another one the block stays closed, and none is written.
- The pictures of the icon block are our own, as `iconPictures` in `@openprim/blocks/media`, so that a server can draw them, too. It has every name that WordPress lists (`core/…`), and a few more that WordPress shows nothing for (`openprim/…`). A name that is not in it opens all the same.
- `src/html` is a reader of our own. The one in `@openprim/util`, parse5, is not exported there. It also repairs markup, and a block must not come back repaired.

Every group of blocks has a path of its own, so that an app loads only what it uses: `@openprim/blocks/text`, `/media`, `/layout`, `/table`, `/embed`, `/dynamic`.

## `@openprim/blocks-react`

```tsx
<BlockEditor
  value={content}
  onValueChange={setContent}
  blocks={[...textBlocks(), ...mediaBlocks()]}
  host={host}
  aria-label="Text"
/>
```

- The value is the saved content. A text that nobody edits comes back as the same characters.
- A text that the editor sent and that comes back late is no news. When the app still has an older one two seconds after the last change, that one goes into the editor.
- The whole text is one ProseMirror document. A block is a node. Each of its fields is a node with inline content, and its children stand in a node of their own. So selecting over several blocks, undo, dragging and copying work the same everywhere.
- A node has `values` (everything but its fields) and `origin`, which leads to the block it was read from. On save, a node that still equals the one made from that block writes that block. If only its children changed, its own markers and parts stay as long as the number of children is the same.
- Whole blocks and files that are dropped on the side of a block stand beside it, in a new row. Anywhere else, also near its top and bottom, they go between the lines.
- Inline tags the toolbar does not know are kept by one mark that holds the name and the attributes of the tag.
- A block that belongs into certain others (`parents`), such as an item of a list, opens in every block that takes anything, because WordPress calls that valid. The editor itself only puts one there when somebody turns the item into such a block, as WordPress does.
- HTML in no block stands in a closed frame. It can be edited as code, and turned into blocks: words between empty lines become paragraphs, and an element becomes the block whose `fromElement` takes it, if nothing gets lost. What fits no block stays as it is. A paragraph with blocks in it stays closed in the same way, because WordPress loses these blocks when it writes the paragraph again. Turned into blocks, they stand below each other.
- A block that no type opens stands in the text as a closed frame. It can be moved, copied, deleted, and edited as code. When its type is known, its markup does not fit its settings. The editor then offers to write it new from the settings and shows both versions, but only when no word gets lost. It can also become plain HTML, or blocks.
- What comes from another page has no scripts, handlers or addresses that run something when it is pasted or dropped, also when it has markers. A block with nothing of that in it stays to the letter, unless its words look like a handler. What a marker says is data here, too, and the app escapes or cleans it when it draws the block. Only what was last copied in the same window comes back whole. A clipboard is never handed on to ProseMirror, because its HTML can name nodes with any code in them.
- Blocks open up to 100 deep in each other. What stands deeper is a closed frame, because a browser cannot draw thousands of them.
- A formula that defines commands of its own is not drawn, because a few hundred letters could become millions. Its LaTeX stays.
- A block can be locked by itself (`lock`), or by the nearest block around it that has a `templateLock`. Its own word counts first. A change that would move or delete a locked block is refused as a whole, whether it comes from a key, a button, a paste or an extension of a group. Undo, and code that somebody writes on purpose, are free.
- One action is one undo step: `change` in `src/editing/history.ts` closes the step before it and behind it. Letters belong together until a pause of a second. A field beside the text, such as a shortcode or a setting, saves every letter too, because the app can save at any time: `useTyping` in `src/parts` keeps what somebody types as it is, and `asTyping` makes one step of it. The keys for undo and redo mean the text in such a field, too, unless its letters are not saved yet. An address is saved when it is complete, and Escape brings the old one back. A field that goes away with what it saves, such as the address of a new picture, and a window with its own button wait until somebody is done.
- Letters marked over several blocks stay a selection of text, and are shown as whole blocks. Typing, Enter, Backspace and formats mean only the marked letters.
- `host` has everything that needs the app: choosing and uploading files, what it knows about a file by its id, finding links and records, previews of dynamic blocks and embeds, patterns. `savePattern` keeps a new pattern. A synced one has an `id`, and the text then only has `<!-- wp:block {"ref":id} /-->` in its place. A block whose need the app does not answer is not in the list of blocks.
- The blocks for media need no answer to be offered: they take an address without `chooseFiles` and `uploadFile`, and show no button for a function that is missing.
- An upload belongs to its block, and not to what draws it: it goes on when the block moves or changes. Its `signal` ends when somebody stops it, when the block is gone, when the text is replaced or opened as code, and when the editor closes or becomes `readOnly`.
- `previewBlock` gets a dynamic block as it is saved, but without what the editor draws around the preview: `style`, and the names for alignment, anchor, classes, colors, letters and border that the type has. `around` has the blocks it stands in, the outermost first and without what is in them. In a loop (`core/query`, `core/terms-query`, `core/comments`) the app answers about the first record that the page shows there. The app is asked again when the block or one around it has other settings, and `Preview` in `src/parts` does all of this.
- `findRecords` finds what a block names by a number or a short name: menus, users, pages, terms of a taxonomy, synced patterns, patterns of the theme and template parts. With `ids` the app gives the titles of the ones that a block names already. `RecordSetting` and `RecordsSetting` in `src/parts` ask it. A number or a short name can always be typed, also when the app has no answer, is slow or does not have this function, so no block needs it.
- `previewEmbed` answers with the `provider`, the `type` and the `html` of an address, as oEmbed has them, or with `null` when nobody knows it. The block saves both in small letters with a hyphen for everything else, because they become classes of the page. The name in the answer counts, as in WordPress, so a post on X is saved as `x`. Without an answer, or with empty `html`, the block saves the name of the service that the editor knows by the address, such as `twitter`, and the address without the slash at its end. The class for the shape comes from the size of the `iframe` in the `html`, so the app passes on the size that the service gave. A photo comes without `html`, and the app makes an `img` of its address. The `html` stands in a frame with `sandbox`: its scripts run there, but never with the origin of the app. Only the players that need an origin of their own keep it, and only at the addresses of their players, because any other address could lead on to a page of the app. The preview of `core/html` runs no script and loads nothing from an address.
- What stands in `core/post-template`, `core/term-template` and `core/comment-template` is edited once. A new `core/query` gets all of `query` and a `queryId` that no other one in the text has. A copy gets a `queryId` of its own, too, and the one that was there before keeps the old one. `core/post-content` is offered only in a loop, because in the text of the post it would hold itself. With `dynamicBlocks({}, { isTemplate: true })` it is offered everywhere.
- `texts` has every word of the editor. A group has its own: `textBlocks({ paragraph: 'Absatz' })`.
- People write in `core/paragraph`. Without it in `blocks`, it is the first block that is made of one text. Enter, a line without a block in a pasted text, and an empty text make that block. An empty one that is alone in the text saves nothing.
- `presets` has the colors, sizes and fonts of the theme. The content saves their names, so the editor has to know them.

What an `EditorBlock` can say about itself:

| Property | What it does |
| --- | --- |
| `fields` | For every field its title, and how it works: two blocks at Enter, a new line at Enter also at the end, lines as in code, words only, no links in what is a link itself, behind the children |
| `element` | The element of a block that shows only its fields and children, as in `h2`. It has no `View`, which makes long texts fast. Only names of text and sections count, and every other one becomes a `div` |
| `View` | A React component for everything else. It shows `content`, where the fields and children are edited |
| `drawsItself` | The shared settings that the `View` draws on a part of its own, such as the border of a picture |
| `node` | Nodes of its own, with a function for each direction. Only for what fields and children cannot hold, such as the cells of a table |
| `styles` | The looks that the menu of the block offers beside the usual one, each with a `name` and a `title`. The chosen one is the class `is-style-<name>` in `className`, where the other classes stay |
| `ChildSettings` | Settings that every block directly in this one gets, such as its width in a row |
| `turnsInto` | What it can become, with a function for each name. The function also gets how many blocks are selected, because WordPress offers some only for several, such as a quote around groups |
| `turnsOut` | What it becomes can also stand outside of what holds it. A list is split around an item that becomes a paragraph or a group, and everything stays in its order |
| `extensions` | Keys and typing rules, such as Tab in a list |
| `fromElement`, `fromFile` | What it makes of a pasted element, and of a dropped file. An address that is pasted alone into an empty line comes as a paragraph with only a link, so a block for videos can take it |
| `fromAddress` | What it makes of that address after a question to the app, such as an embed. The line is a link until the answer is there. Then the block takes its place as an undo step of its own, but only if nobody has changed the line |

Colors, fonts, sizes and classes are gone from an element before `fromElement` sees it. Pasted Markdown comes as HTML, and rows from a spreadsheet come in a `table`, also when they are only words with tabs between them. An address pasted on selected words makes a link of them, or takes their place where links cannot be. The element belongs to a document in which nothing loads or runs, so a new one next to it comes from `element.ownerDocument`, and not from `document`.

Of the classes in `className`, the editor draws the ones that start with `has-`, `is-` or `wp-`. The others stay in the content, but could be classes of the page around the editor.

`values` has the defaults of the type wherever a block gets it from the editor: in `element`, `View`, `Toolbar` and `Settings`. The last three also get the `editor`, for what is more than new values, such as moving an item of a list. `isOffered: false` keeps a block out of the list of blocks, and out of a new block that can hold it. As a function it decides for the place where the new block would go, such as for a page break, which only stands directly in the text. `isFixed` is for a part that its block needs, such as the title in an accordion: it cannot be moved, copied or deleted alone. A choice can bring values, texts and children, and a new block of any kind starts with the children of its first choice. A block is the variant whose `values` it has, or the one whose `matches` says so.

The shared settings are shown by the editor for the `supports` of the type, and drawn on the block. A group writes nothing for them. What groups build their toolbars and settings with is in `src/parts`.

Parts: list of blocks behind "/", "+" and between two blocks, toolbar at the block, settings at the side, overview of the blocks and of the headings, selecting several blocks, moving by button, key and mouse, copying blocks and their look, locking, naming and hiding, patterns, grouping, turning into another block, undo, code view of one block and of the text, list of all keys.

Behind "/" the list begins with nine blocks, the ones used last first, and looks through all of them as soon as somebody types. Behind "+" it shows all of them at once. `Escape` leaves the text and selects nothing. The first button of the toolbar selects what is around a block, and `Ctrl` + `A` goes on from the words to the blocks beside them and then to what is around them.

All keys stand in `src/editor/key-names.ts`. Saving belongs to the app, so `Ctrl` + `S` is left to it. `Tab` is left to the browser: the tools of the block stand before the text, and the settings behind it.

## Folders

One group is one folder in both packages: `src/text`, `src/media`, `src/layout`, `src/table`, `src/embed`, `src/dynamic`. Whoever writes a group stays in its folders. `src/types.ts` changes only together with this document.

## Tests

- Rule 1 on made-up and broken texts, with random ones among them.
- For each block: every setting is read, written, and written the same again.
- Outside this repository, a real WordPress accepts what the editor saves, and the same steps in both editors save the same content.
