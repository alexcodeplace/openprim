const SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'sms'])

/**
 * Whether a button may lead there: a page, a mail, a call or message, or a place in the same site. A browser ignores
 * control characters and white space in front of and within the scheme, so they do not count here either.
 */
export function isButtonAddress(address: string): boolean {
  const scheme = /^([^/?#]*?):/.exec(address.replace(/[\u0000-\u0020\u007f-\u009f]+/g, ''))?.[1]
  return address.trim() !== '' && (scheme === undefined || SCHEMES.has(scheme.toLowerCase()))
}
