export function bytesToHex(bytes: Uint8Array | ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
