/** Whether the key is for real payments. Undefined for a key that doesn't say it. */
export function isLiveKey(secretKey: unknown): boolean | undefined {
  const [, mode] = /^(?:sk|rk)_(live|test)_/.exec(String(secretKey)) ?? []
  return mode === undefined ? undefined : mode === 'live'
}
