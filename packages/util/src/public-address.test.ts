import { describe, expect, it } from 'vitest'
import { isNotPublicError, isPublicHost, isPublicIp, NotPublicError, publicUrl } from './public-address.js'

describe('isPublicIp', () => {
  it.each(['8.8.8.8', '1.1.1.1', '9.255.255.255', '11.0.0.0', '168.63.129.15', '168.63.129.17', '172.15.255.255', '172.32.0.1', '223.255.255.255', '2606:4700::6810:84e5', '2a00:1450:4001:81b::200e',
    '2A00:1450:4001:081B:0000:0000:0000:200E', '2001:200::1', '3fff:1000::1'])('takes %s', (address) => {
    expect(isPublicIp(address)).toBe(true)
  })

  it.each([
    ['0.0.0.0', '0.255.255.255'], ['10.0.0.0', '10.255.255.255'], ['100.64.0.0', '100.127.255.255'], ['127.0.0.0', '127.255.255.255'],
    ['168.63.129.16', '168.63.129.16'], ['169.254.0.0', '169.254.169.254'], ['172.16.0.0', '172.31.255.255'], ['192.0.0.0', '192.0.0.255'], ['192.0.2.0', '192.0.2.255'],
    ['192.88.99.0', '192.88.99.255'], ['192.168.0.0', '192.168.255.255'], ['198.18.0.0', '198.19.255.255'], ['198.51.100.0', '198.51.100.255'],
    ['203.0.113.0', '203.0.113.255'], ['224.0.0.0', '239.255.255.255'], ['240.0.0.0', '255.255.255.255'],
  ])('refuses the range from %s to %s', (first, last) => {
    expect([isPublicIp(first), isPublicIp(last)]).toEqual([false, false])
  })

  it.each([
    '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '64:ff9b:1::1', '100::1', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1',
    '2001::1', '2001:2::1', '2001:10::1', '2001:20::1', '2001:db8::1', '2002:7f00:1::', '2002:808:808::', '3fff::1', '3fff:fff::1', '5f00::1',
  ])('refuses %s', (address) => {
    expect(isPublicIp(address)).toBe(false)
  })

  it.each([
    '', 'x', 'example.com', '1.2.3', '1.2.3.4.5', '256.1.1.1', '8.8.8.8 ', '012.1.1.1', '08.8.8.8', '0x8.8.8.8', '134744072', '1::2::3', '2606:4700', '12345::',
    '[2606:4700::1]', '2606:4700::1%eth0', '2606:4700::1]/x', '2606:4700::1]@[::1',
  ])('refuses "%s", which is no address', (address) => {
    expect(isPublicIp(address)).toBe(false)
  })

  it('never throws', () => {
    for (const value of [':'.repeat(100_000), undefined, null, 8, {}, Symbol('x')]) expect(isPublicIp(value as unknown as string)).toBe(false)
  })
})

describe('isPublicHost', () => {
  it.each(['example.com', 'old.example.com.', 'EXAMPLE.com', 'xn--caf-dma.example', 'a_b.example.com', 'internal.example.com', '8.8.8.8', '[2606:4700::1]'])('takes %s', (host) => {
    expect(isPublicHost(host)).toBe(true)
  })

  it.each([
    'localhost', 'localhost.', 'localhost..', 'intranet', 'printer.local', 'x.localhost', 'nas.localdomain', 'db.internal', 'DB.Internal.', 'wiki.intranet', 'files.private',
    'pc.lan', 'nas.home', 'ad.corp', 'kubernetes.default.svc', 'db.service.consul', 'a.invalid', 'a.test', 'a.onion', 'router.home.arpa', '1.0.0.127.in-addr.arpa',
    '127.0.0.1', '127.0.0.1.', '[::1]', '[::ffff:127.0.0.1]', '[8.8.8.8]', '[2606:4700::1', '.example.com', 'example..com', 'a.1', 'a.0x7f', '', '.',
    'example.com/path', 'user@example.com', 'exa mple.com', `${'a'.repeat(64)}.com`, `${'a.'.repeat(130)}com`,
  ])('refuses "%s"', (host) => {
    expect(isPublicHost(host)).toBe(false)
  })

  it('never throws', () => {
    for (const value of [undefined, null, 5, {}]) expect(isPublicHost(value as unknown as string)).toBe(false)
  })
})

describe('publicUrl', () => {
  it('gives the address back, ready to use', () => {
    expect(publicUrl(' https://Hooks.Example.com/a?b=c#d ')?.href).toBe('https://hooks.example.com/a?b=c#d')
    expect(publicUrl(new URL('https://example.com/'))?.href).toBe('https://example.com/')
    expect(publicUrl('https://example.com:443/')?.href).toBe('https://example.com/')
    expect(publicUrl('https://example.com./')).not.toBeNull()
  })

  it.each([
    'http://example.com/', 'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,x', 'example.com', '//example.com', '',
    'https://user:pw@example.com/', 'https://user@example.com/', 'https://:pw@example.com/', 'https://example.com:8443/',
    'https://127.0.0.1/', 'https://0x7f.1/', 'https://2130706433/', 'https://0177.0.0.1/', 'https://8.8.8.8/', 'https://8.8.8.8./', 'https://１２７.0.0.1/', 'https://[::1]/', 'https://[2606:4700::1]/',
    'https://localhost/', 'https://localhost../', 'https://redis/', 'https://db.internal/', 'https://db.internal./',
  ])('refuses "%s"', (value) => {
    expect(publicUrl(value)).toBeNull()
  })

  it('never throws', () => {
    for (const value of [undefined, null, 5, {}, Object.create(null), Symbol('x')]) expect(publicUrl(value)).toBeNull()
  })

  it('allows other protocols and ports only where the app says so', () => {
    expect(publicUrl('http://example.com/', { protocols: ['http:', 'https:'] })).not.toBeNull()
    expect(publicUrl('http://example.com:443/', { protocols: ['http:', 'https:'] })).toBeNull()
    expect(publicUrl('https://example.com:8443/', { ports: 'any' })?.port).toBe('8443')
    expect(publicUrl('https://10.0.0.1:8443/', { ports: 'any' })).toBeNull()
    expect(publicUrl('https://example.com/', { protocols: [] })).toBeNull()
  })
})

it('knows its error from any copy of the package', () => {
  const error = new NotPublicError('db.example.com')
  expect(error).toMatchObject({ name: 'NotPublicError', host: 'db.example.com', message: 'db.example.com is not on the public internet' })
  expect(isNotPublicError(error)).toBe(true)
  expect(isNotPublicError({ name: 'NotPublicError', host: 'db.example.com' })).toBe(true)
  for (const other of [new Error('no'), { name: 'NotPublicError' }, null, undefined, 'NotPublicError']) expect(isNotPublicError(other)).toBe(false)
})
