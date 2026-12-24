/** The three texts of an HTML block. WordPress keeps them in one, with its own attribute on the first two. */
export interface CodeParts {
  readonly html: string
  readonly css: string
  readonly javascript: string
}

const PARTS = /^(?:<style data-wp-block-html="css">\n([\s\S]*?)\n<\/style>(?:\n\n|$))?(?:<script data-wp-block-html="js">\n([\s\S]*?)\n<\/script>(?:\n\n|$))?([\s\S]*)$/

export function joinCode({ html, css, javascript }: CodeParts): string {
  return [
    css && `<style data-wp-block-html="css">\n${css}\n</style>`,
    javascript && `<script data-wp-block-html="js">\n${javascript}\n</script>`,
    html,
  ].filter(Boolean).join('\n\n')
}

/** Everything is HTML when the parts would not come together to the same text again. */
export function splitCode(content: string): CodeParts {
  const [, css = '', javascript = '', html = ''] = PARTS.exec(content) ?? []
  const parts = { html, css, javascript }
  return joinCode(parts) === content ? parts : { html: content, css: '', javascript: '' }
}
