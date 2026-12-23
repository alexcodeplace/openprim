/**
 * The last part of an address, made from a title: "What's new?" becomes "whats-new". Letters of every script stay, accents
 * on Latin letters go. A title without letters or numbers gives an empty text. `put` takes only a-z, 0-9 and "-" in a slug;
 * `createContentEntry` takes every script.
 */
export function slugFrom(title: string, maxLength = 80): string {
  const slug = title
    .normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC')
    .toLowerCase()
    .replace(/['’]/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+/u, '')
  return Array.from(slug).slice(0, maxLength).join('').replace(/-+$/u, '')
}
