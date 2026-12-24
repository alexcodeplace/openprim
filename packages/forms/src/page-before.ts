/** The path of the page that the visitor came from. Only of a page of this site, because anybody can link here. */
export function pageBefore(request: Request, origins: readonly string[]): string {
  try {
    const page = new URL(request.headers.get('referer') ?? '')
    // One slash at the start: with two, the browser would read the path as the name of another site.
    return origins.includes(page.origin) ? page.pathname.replace(/^\/+/, '/') + page.search : '/'
  } catch {
    return '/'
  }
}
