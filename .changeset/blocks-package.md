---
"@openprim/blocks": minor
---

New package: reads, changes and writes texts in the block format of WordPress, without WordPress.

```ts
const blocks = readBlocks(content)
writeBlocks(blocks) === content // always, for broken texts too

const safe = cleanBlocks(content, (html) => sanitize(html)) // your own function for HTML, and the markers stay in place
const html = await renderBlocks(safe, { dynamic: (block) => (block.name === 'core/latest-posts' ? latestPosts(block.attributes) : null) })
```

- `openBlock` and `closeBlock` turn a block into its settings and texts, and back. A block that would not come back the same isn't opened.
- What nobody changes keeps its exact characters.
- Each group of blocks has a path of its own, such as `@openprim/blocks/text`.
- It needs no DOM, so it runs in Cloudflare Workers.
