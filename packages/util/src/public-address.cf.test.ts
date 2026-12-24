// Runs inside workerd (vitest.cloudflare.config.ts), because the checks lean on the runtime's own parser of addresses.
import { expect, it } from 'vitest'
import { isPublicHost, isPublicIp, publicUrl } from './public-address.js'

it('tells public from private in the Workers runtime', () => {
  for (const address of ['8.8.8.8', '2606:4700::6810:84e5', '2A00:1450:4001:081B:0000:0000:0000:200E']) expect(isPublicIp(address), address).toBe(true)
  for (const address of ['10.0.0.1', '::1', '::ffff:8.8.8.8', '64:ff9b::1', '2001:db8::1', '2002:7f00:1::', '2606:4700', '2606:4700::1]/x']) expect(isPublicIp(address), address).toBe(false)
  expect([isPublicHost('example.com'), isPublicHost('[::1]'), isPublicHost('db.internal')]).toEqual([true, false, false])
  expect(publicUrl('https://hooks.example.com/a')?.href).toBe('https://hooks.example.com/a')
  for (const address of ['https://0x7f.1/', 'https://2130706433/', 'https://[::1]/', 'https://user:pw@example.com/', 'https://example.com:8443/', 'https://localhost../']) {
    expect(publicUrl(address), address).toBeNull()
  }
})
