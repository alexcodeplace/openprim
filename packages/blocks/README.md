# @openprim/blocks

Reads, changes and writes texts in the block format of WordPress, without WordPress. A site that moves away from WordPress keeps its columns, buttons and settings, and one that stays next to it can write texts that WordPress opens.

More on the package page: [openprim.net/packages/blocks](https://openprim.net/packages/blocks)

```sh
npm install @openprim/blocks
```

```ts
import { cleanBlocks, readBlocks, renderBlocks, writeBlocks } from '@openprim/blocks'

const content = `<!-- wp:paragraph {"textColor":"accent"} -->
<p class="has-accent-color has-text-color">Hello</p>
<!-- /wp:paragraph -->

<!-- wp:latest-posts {"postsToShow":3} /-->`

const blocks = readBlocks(content) // a paragraph, the empty line, and a block that the server fills
blocks[0]?.attributes // { textColor: 'accent' }
writeBlocks(blocks) === content // always, for broken texts too

const html = await renderBlocks(content, {
  dynamic: (block) => (block.name === 'core/latest-posts' ? '<ul><li>My newest post</li></ul>' : null),
})
```

It has no dependencies and needs no DOM, so it runs in Node, in the browser and in Cloudflare Workers.

| Call | Result |
| --- | --- |
| `readBlocks(content)` | The blocks. It never throws: what is not a block has `name: null` |
| `writeBlocks(blocks)` | The text. It adds nothing between blocks, so put an empty line there yourself, as `{ name: null, attributes: {}, parts: ['\n\n'], children: [] }` |
| `changeBlock(block, change)` | The block with other `attributes`, `parts` or `children`. Its markers stay as they were where they still fit |
| `openBlock(type, block)` | The settings and texts of the block, or `null` when this type would not write the same block again and does not know it from an older version either |
| `closeBlock(type, content, block)` | The block, written from its settings and texts. With the block it came from, what did not change keeps its exact text |
| `cleanBlocks(content, clean)` | The text with the markup of every block cleaned by your function, and the markers in place |
| `renderBlocks(content, { dynamic })` | The HTML for the page, without markers |

## HTML from people you don't trust

This package cleans nothing itself. `renderBlocks` hands out the markup as it stands in the text, scripts in `core/html` included. Pass the function that your app uses for HTML, and do it every time before you save or show a text, whoever wrote it:

```ts
const safe = cleanBlocks(content, (html) => sanitize(html))
```

Your function never sees a marker. It gets the markup of a block in one piece, with a word such as `blockplace0x0z` in the place of each child. When it takes out an element, the blocks in it are gone, too. A block in an attribute, a script, a drawing or a `select` is gone as well.

What is up to your function:

- It has to give back whole markup, with an end for every tag. Most cleaners do.
- `id` and `name` can hide names that the scripts of your page use, and `class` and `style` can lay an element over your page. Leave out or change what your page can't bear.
- `cleanBlocks` asks it once for every block. A long text takes longer, so limit the length of what you take from people.

### What nobody has cleaned

What a marker says is data and not HTML, so `cleanBlocks` leaves it as it is. `dynamic` gets it as `block.attributes`, and `renderBlocks` puts what `dynamic` returns into the page as it is. So for every block that your server draws:

- Escape each text. Where a setting is HTML, such as the `label` of a menu link, give it to your cleaner.
- Check each address, such as `url` in `core/embed` or `core/navigation-link`. It can be `javascript:`. `isButtonAddress` from `@openprim/blocks/table` says whether a link may lead there, and `mediaAddress` from `@openprim/blocks/media` whether a page may load it.
- Take the name of an element (`tagName`), of a class or of a style only from a list of your own.
- Check the kind of each value. Where you expect a text there can be an object, and `String()` fails for some of them. A name can be `__proto__`, so look names up with `Object.hasOwn`, and don't merge settings into an object of your own.
- A shortcode, and the address in an embed, are only words to this package. Whatever your app makes of them, it has to check.
- The HTML that the provider of an embed sends is code from somebody else. Show it in an `iframe` with `sandbox`, and without `allow-same-origin`.

## On the page

`renderBlocks` asks `dynamic` for every block. Return HTML for the ones your server fills, or a promise of it, and `null` for the others.

A list of posts (`core/query`) has the design of one post in `core/post-template`. Render the children of the template once for every post, with a `dynamic` that knows the post:

```ts
const design = writeBlocks(template.children)
const items = await Promise.all(posts.map((post) => renderBlocks(design, { dynamic: (block) => showOf(post, block) })))
```

`core/term-template` and `core/comment-template` work the same way.

A block from an older version comes to `dynamic` as it was saved, such as a `core/query` with `categoryIds`. `openBlock` gives you its settings in the way of today.

The layout of a block stands only in its marker, so the HTML gets classes for it, such as `is-layout-flex` and `is-content-justification-center`. The styles for them, and for the `has-…` and `wp-block-…` classes, are up to your page. So are the space between children (`style.spacing.blockGap`), the place of a block in a row or a grid (`style.layout`, also the width of a spacer there) and own colors of links, which stand only in the marker, too. WordPress adds `has-global-padding` for themes with space at the sides of the page. Here, style `is-layout-constrained` for that. A block that somebody has hidden in WordPress is left out. One that is hidden only on some screens gets `wp-block-hidden-mobile`, `wp-block-hidden-tablet` or `wp-block-hidden-desktop`, and your page hides it there.

## Blocks you can edit

A `BlockType` knows how one block keeps its settings and texts. Each group of them has a path of its own, so that your app loads only what it uses: `@openprim/blocks/text`, `/media`, `/layout`, `/table`, `/embed` and `/dynamic`.

```ts
import { closeBlock, openBlock, readBlocks, writeBlocks } from '@openprim/blocks'
import { textTypes } from '@openprim/blocks/text'

const changed = readBlocks(content).map((block) => {
  const type = textTypes.find(({ name }) => name === block.name)
  const opened = type && openBlock(type, block)
  if (!type || !opened) return block // stays as it is
  return closeBlock(type, { ...opened, values: { ...opened.values, textColor: 'contrast' } }, block)
})
writeBlocks(changed)
```

A block opens only when its type would write the same block again. So nothing gets lost in a block with markup that the type doesn't know. Many types also know how older versions of WordPress wrote them, such as a list without a block for each item. Such a block is written in the way of today as soon as something in it changes.

### Pictures, films and files

A block of `@openprim/blocks/media` opens only when its addresses are http, https or relative, and `mediaAddress(address)` gives you `undefined` for every other one. A picture can also be a bitmap in a `data:` address (`pictureAddress`), and lead to a mail or a call (`linkAddress`).

An icon has no markup, so your server draws it. `iconPictures` has the drawings that the editor offers:

```ts
import { iconPictures } from '@openprim/blocks/media'

const dynamic = (block: Block) => { // Block comes from '@openprim/blocks'
  const { icon } = block.attributes
  const drawing = block.name === 'core/icon' && typeof icon === 'string' && Object.hasOwn(iconPictures, icon) ? iconPictures[icon] : undefined
  return drawing
    ? `<div class="wp-block-icon"><svg viewBox="0 0 24 24" width="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${drawing}"/></svg></div>`
    : null
}
```

WordPress draws the names that start with `core/` itself. For the few that start with `openprim/`, and for every name it does not know, its page shows nothing.

A cover can have a video from another site behind its words (`backgroundType: "embed-video"`). The content has only the address of it, as text in `wp-block-embed__wrapper`. WordPress shows a player there that starts by itself, repeats, and has no sound and no buttons. Your server has to do the same, or the page shows the address.

A playlist saves its tracks without markup, too. The address, title and artist of each stand in `block.attributes`.

This package is written from public documentation and from what WordPress saves. It is not affiliated with WordPress.
