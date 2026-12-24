/** What your server says about a page, so that the browser can report it. It is the same for every visitor. */
export interface VisitMark {
  readonly page: string
  /** The words of a search that found nothing. */
  readonly missed?: string
  /** The signature. */
  readonly key: string
}

/** What the browser adds to the mark. */
export interface VisitReport extends VisitMark {
  /** Somebody came to the site with this page, instead of going on from another one. */
  readonly arrived: boolean
  /** The host they came from, or the `utm_source` of the link. Empty when nobody knows. */
  readonly from: string
}
