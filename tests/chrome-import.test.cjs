// Import from Chrome: Chrome's encrypted values decrypted, cookie rows turned into DevTools cookies (src/main/chrome-import.ts).
// Run: npx esbuild src/main/chrome-import.ts --bundle --platform=node --format=cjs --outfile=.chrome-import.cjs && node --test tests/chrome-import.test.cjs
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), crypto = require('node:crypto')
const { keyFrom, decrypt, toCdp, siteOf } = require(path.join(__dirname, '..', '.chrome-import.cjs'))
const IV = Buffer.alloc(16, ' ')
const enc = (key, buf) => { const c = crypto.createCipheriv('aes-128-cbc', key, IV); return Buffer.concat([Buffer.from('v10'), c.update(buf), c.final()]) }
const key = keyFrom('chrome-secret')
test('decrypts, dropping the host hash of cookie database 24', () => {
  const hashed = Buffer.concat([crypto.createHash('sha256').update('.a.com').digest(), Buffer.from('session=abc')])
  assert.equal(decrypt(enc(key, hashed), key, '.a.com'), 'session=abc')
  assert.equal(decrypt(enc(key, Buffer.from('pw')), key), 'pw')
  assert.equal(decrypt(enc(keyFrom('other'), Buffer.from('pw')), key), null)
  assert.equal(decrypt(Buffer.from('v11xxxxxxxxxxxxxxxxx'), key), null)
})
test('cookie rows become DevTools cookies', () => {
  const future = (Date.now() / 1000 + 86400 + 11644473600) * 1e6
  const row = { host_key: '.a.com', name: 'sid', ev: enc(key, Buffer.from('x')).toString('hex'), path: '/', expires_utc: future, is_secure: 1, is_httponly: 1, samesite: 0, priority: 1, source_scheme: 2, source_port: 443, has_expires: 1, top_frame_site_key: '' }
  const c = toCdp(row, key, false)
  assert.equal(c.domain, '.a.com'); assert.equal(c.value, 'x'); assert.equal(c.sameSite, 'None'); assert.equal(c.httpOnly, true); assert.ok(c.expires > Date.now() / 1000)
  const host = toCdp({ ...row, host_key: 'www.a.com', is_secure: 0 }, key, false)
  assert.equal(host.url, 'http://www.a.com/'); assert.equal(host.domain, undefined); assert.equal(host.sameSite, undefined)
  assert.equal(toCdp({ ...row, expires_utc: 13000000000000000 }, key, false), null)
  assert.equal(toCdp({ ...row, has_expires: 0 }, key, false).expires, undefined)
})
test('sites', () => {
  assert.equal(siteOf('.mail.google.com'), 'google.com'); assert.equal(siteOf('www.bbc.co.uk'), 'bbc.co.uk'); assert.equal(siteOf('localhost'), 'localhost')
})
