/** HTML as elements that are never part of the page, so that nothing in it loads or runs. */
export function parse(html: string): DocumentFragment {
  const template = document.createElement('template')
  template.innerHTML = html
  return template.content
}
