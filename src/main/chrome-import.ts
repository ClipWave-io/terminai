import { execFile } from 'node:child_process'
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Chrome → TerminAI Browser: the person's Chrome logins (cookies) and saved passwords, from every Chrome profile, so
 * whatever is signed in in Chrome is signed in in TerminAI Browser too. Chrome encrypts them with a key in the macOS
 * keychain ("Chrome Safe Storage"); they are decrypted here, in this process, and handed to the running TerminAI
 * Browser over its local debugging port (cookies through Storage.setCookies, passwords through its own password
 * manager page), so the browser stores them with its own encryption. Nothing is written to disk in plain text,
 * shown or sent anywhere else.
 *
 * Kept up to date: after the first import TerminAI syncs again by itself when Chrome's files change. A site's cookies
 * come over again only when Chrome has newer ones for it than at the last sync (a new login in Chrome), so a login
 * made in TerminAI Browser is not undone; per site, the Chrome profile used most recently for it wins.
 */
const CHROME = () => join(process.env.HOME ?? '', 'Library/Application Support/Google/Chrome')
const run = (cmd: string, args: string[], input?: string) => new Promise<string>((resolve, reject) => {
  const p = execFile(cmd, args, { maxBuffer: 512 << 20 }, (e, out, err) => e ? reject(new Error(String(err || e.message).trim())) : resolve(out))
  if (input !== undefined) p.stdin?.end(input)
})
export const keyFrom = (secret: string) => pbkdf2Sync(secret, 'saltysalt', 1003, 16, 'sha1')
const IV = Buffer.alloc(16, ' ')
/** A value Chrome encrypted ("v10", AES-128-CBC); from cookie database version 24 on, the plain text starts with the SHA-256 of the host. */
export function decrypt(blob: Buffer, key: Buffer, host?: string): string | null {
  if (blob.length < 4 || blob.subarray(0, 3).toString() !== 'v10') return null
  try {
    const d = createDecipheriv('aes-128-cbc', key, IV)
    let plain = Buffer.concat([d.update(blob.subarray(3)), d.final()])
    if (host !== undefined && plain.length >= 32 && plain.subarray(0, 32).equals(createHash('sha256').update(host).digest())) plain = plain.subarray(32)
    return plain.toString('utf8')
  } catch { return null }
}

/** Rows of a query on a copy of a Chrome database (Chrome keeps the original locked while it runs). */
async function query(db: string, sql: (cols: string[]) => string): Promise<Record<string, any>[]> {
  const dir = await mkdtemp(join(tmpdir(), 'terminai-import-'))
  try {
    const work = join(dir, 'db')
    await copyFile(db, work)
    for (const x of ['-wal', '-journal']) if (existsSync(db + x)) await copyFile(db + x, work + x).catch(() => {})
    const table = /cookies/i.test(db) ? 'cookies' : 'logins'
    const cols = (await run('/usr/bin/sqlite3', ['-readonly', work, `select name from pragma_table_info('${table}')`])).split('\n').filter(Boolean)
    const out = await run('/usr/bin/sqlite3', ['-readonly', '-json', work, sql(cols)])
    return out.trim() ? JSON.parse(out) : []
  } finally { await rm(dir, { recursive: true, force: true }) }
}
async function secret(service: string, account: string): Promise<string> {
  return (await run('/usr/bin/security', ['find-generic-password', '-w', '-s', service, '-a', account])).trim()
}
// Chrome's key, kept in TerminAI's own keychain item after the first import so later syncs ask macOS nothing.
const CACHE = { service: 'TerminAI Browser Chrome import', account: 'Chrome' }
async function chromeKey(): Promise<Buffer> {
  const cached = await secret(CACHE.service, CACHE.account).catch(() => '')
  if (/^[0-9a-f]{32}$/.test(cached)) return Buffer.from(cached, 'hex')
  const key = keyFrom(await secret('Chrome Safe Storage', 'Chrome').catch(() => { throw Error('macOS did not allow reading Chrome\'s key (click Always Allow when it asks).') }))
  await run('/usr/bin/security', ['add-generic-password', '-U', '-s', CACHE.service, '-a', CACHE.account, '-w', key.toString('hex')]).catch(() => {})
  return key
}

export type ImportResult = { cookies: number; passwords: number; bookmarks: boolean; profile: string; sites?: number }
type Profile = { dir: string; name: string }

/** Chrome's profile last used (from its Local State), with its name. */
export async function chromeProfile(): Promise<Profile> {
  const root = CHROME()
  try { const s = JSON.parse(await readFile(join(root, 'Local State'), 'utf8')); const p = s.profile?.last_used || 'Default'; return { dir: join(root, p), name: s.profile?.info_cache?.[p]?.name || p } }
  catch { return { dir: join(root, 'Default'), name: 'Default' } }
}
/** Every Chrome profile on this Mac (folder and the name Chrome shows), the last used first. */
export async function chromeProfiles(): Promise<Profile[]> {
  const root = CHROME()
  try {
    const s = JSON.parse(await readFile(join(root, 'Local State'), 'utf8')), last = s.profile?.last_used || 'Default'
    const all = Object.entries(s.profile?.info_cache ?? {}).map(([k, v]: [string, any]) => ({ dir: join(root, k), name: String(v?.name || k), key: k }))
    return all.filter(p => existsSync(p.dir)).sort((a, b) => (b.key === last ? 1 : 0) - (a.key === last ? 1 : 0)).map(({ dir, name }) => ({ dir, name }))
  } catch { return existsSync(join(root, 'Default')) ? [{ dir: join(root, 'Default'), name: 'Default' }] : [] }
}
/** Can TerminAI read Chrome's profile at all? Throws NEEDS_FULL_DISK_ACCESS when macOS keeps it private. */
export async function checkChromeAccess(): Promise<void> {
  const root = CHROME()
  if (!existsSync(root)) throw Error('Google Chrome is not installed on this Mac (no Chrome profile found).')
  try { await readFile(join(root, 'Local State')) } catch (e: any) { if (e?.code === 'EPERM' || e?.code === 'EACCES') throw Error('NEEDS_FULL_DISK_ACCESS') }
  for (const p of await chromeProfiles()) {
    try { await readFile(join(p.dir, 'Preferences')) } catch (e: any) { if (e?.code === 'EPERM' || e?.code === 'EACCES') throw Error('NEEDS_FULL_DISK_ACCESS') }
    break
  }
}

/** The site a cookie host belongs to (example.com for www.example.com and .example.com; example.co.uk kept whole). */
export function siteOf(host: string): string {
  const parts = host.replace(/^\./, '').toLowerCase().split('.')
  if (parts.length <= 2 || /^\d+$/.test(parts[parts.length - 1])) return parts.join('.')
  const tld = parts[parts.length - 1], sl = parts[parts.length - 2]
  return parts.slice(tld.length === 2 && /^(co|com|org|net|gov|ac|edu|ne|or|go|gob)$/.test(sl) ? -3 : -2).join('.')
}

const EPOCH_1601 = 11644473600
type CdpCookie = Record<string, unknown>
/** A Chrome cookie row as the CookieParam of the DevTools protocol, or null when it is expired or unreadable. */
export function toCdp(r: Record<string, any>, key: Buffer, hashed: boolean, now = Date.now() / 1000): CdpCookie | null {
  const host = String(r.host_key ?? '')
  const value = r.ev ? decrypt(Buffer.from(String(r.ev), 'hex'), key, hashed ? host : undefined) : String(r.value ?? '')
  if (value === null || !host || !r.name) return null
  const persistent = Number(r.has_expires ?? r.is_persistent ?? 1) === 1
  const expires = Number(r.expires_utc) / 1e6 - EPOCH_1601
  if (persistent && expires > 0 && expires < now) return null
  const secure = Number(r.is_secure) === 1, path = String(r.path || '/')
  const c: CdpCookie = { name: String(r.name), value, path, secure, httpOnly: Number(r.is_httponly) === 1 }
  if (host.startsWith('.')) c.domain = host
  else c.url = `${secure ? 'https' : 'http'}://${host}${path}`
  if (persistent && expires > 0) c.expires = Math.floor(expires)
  const same = ({ 0: 'None', 1: 'Lax', 2: 'Strict' } as Record<number, string>)[Number(r.samesite)]
  if (same && (same !== 'None' || secure)) c.sameSite = same
  const pri = ({ 0: 'Low', 1: 'Medium', 2: 'High' } as Record<number, string>)[Number(r.priority)]
  if (pri) c.priority = pri
  const scheme = ({ 0: 'Unset', 1: 'NonSecure', 2: 'Secure' } as Record<number, string>)[Number(r.source_scheme)]
  if (scheme) c.sourceScheme = scheme
  if (Number(r.source_port) > 0) c.sourcePort = Number(r.source_port)
  if (r.top_frame_site_key) { if (!secure) return null; c.partitionKey = { topLevelSite: String(r.top_frame_site_key), hasCrossSiteAncestor: Number(r.has_cross_site_ancestor) === 1 } }
  return c
}

/** A connection to the browser's DevTools endpoint (browser target; pages through flat sessions). */
async function devtools(port: number) {
  const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() as { webSocketDebuggerUrl: string }
  const ws = new WebSocket(v.webSocketDebuggerUrl)
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(Error('TerminAI Browser did not answer')) })
  let n = 0
  const pending = new Map<number, (m: any) => void>()
  ws.onmessage = e => { const m = JSON.parse(String(e.data)); pending.get(m.id)?.(m); pending.delete(m.id) }
  const send = (method: string, params: object = {}, sessionId?: string, ms = 60_000) => new Promise<any>((resolve, reject) => {
    const id = ++n
    const t = setTimeout(() => { pending.delete(id); reject(Error(`${method} timed out`)) }, ms)
    pending.set(id, m => { clearTimeout(t); m.error ? reject(Error(m.error.message)) : resolve(m.result) })
    ws.send(JSON.stringify({ id, method, params, sessionId }))
  })
  return { send, close: () => ws.close() }
}

type SyncState = { sites: Record<string, number>; passwords: Record<string, string>; stamp?: string; at?: number; auto?: boolean }
async function loadState(file: string): Promise<SyncState> {
  try { const s = JSON.parse(await readFile(file, 'utf8')); return { sites: s.sites ?? {}, passwords: s.passwords ?? {}, stamp: s.stamp, at: s.at, auto: s.auto } } catch { return { sites: {}, passwords: {} } }
}
const DBS = ['Cookies', 'Network/Cookies', 'Login Data', 'Login Data For Account']
/** Changes whenever one of Chrome's cookie or password files changes. */
export async function chromeStamp(): Promise<string> {
  const parts: string[] = []
  for (const p of await chromeProfiles()) for (const f of DBS) { const s = await stat(join(p.dir, f)).catch(() => null); if (s) parts.push(`${p.dir}/${f}:${s.mtimeMs}`) }
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}
/** Whether an earlier import turned on automatic syncing and Chrome changed since. */
export async function syncDue(stateFile: string): Promise<boolean> {
  const s = await loadState(stateFile)
  return !!s.auto && s.stamp !== await chromeStamp().catch(() => s.stamp)
}

/**
 * Brings Chrome's logins and passwords into the running TerminAI Browser (DevTools on `port`). `source`: one Chrome
 * profile's folder, or all of them when left out. `force` (the Import button): every site's cookies, not only the ones
 * newer in Chrome.
 */
export async function syncFromChrome(port: number, stateFile: string, opts: { source?: string; force?: boolean } = {}): Promise<ImportResult> {
  await checkChromeAccess()
  const all = await chromeProfiles()
  const profiles = opts.source ? all.filter(p => p.dir === opts.source) : all
  if (!profiles.length) throw Error('No Google Chrome profile found on this Mac.')
  const key = await chromeKey()
  const state = await loadState(stateFile), stamp = await chromeStamp()

  // Cookies: per site, the Chrome profile that used it last.
  const best = new Map<string, { at: number; cookies: CdpCookie[] }>()
  for (const p of profiles) {
    const db = existsSync(join(p.dir, 'Network/Cookies')) ? join(p.dir, 'Network/Cookies') : join(p.dir, 'Cookies')
    if (!existsSync(db)) continue
    let version = 0
    try { version = Number((await run('/usr/bin/sqlite3', ['-readonly', `file:${db}?mode=ro&immutable=1`, "select value from meta where key='version'"])).trim()) } catch {}
    const rows = await query(db, cols => `select ${cols.filter(c => c !== 'encrypted_value').join(',')}, hex(encrypted_value) as ev from cookies`).catch(() => [])
    const bySite = new Map<string, { at: number; cookies: CdpCookie[] }>()
    for (const r of rows) {
      const c = toCdp(r, key, version >= 24); if (!c) continue
      const site = siteOf(String(r.host_key)), at = Math.max(Number(r.last_update_utc) || 0, Number(r.creation_utc) || 0)
      const e = bySite.get(site) ?? { at: 0, cookies: [] }
      e.at = Math.max(e.at, at); e.cookies.push(c); bySite.set(site, e)
    }
    for (const [site, e] of bySite) if (!best.has(site) || best.get(site)!.at < e.at) best.set(site, e)
  }
  const cookies: CdpCookie[] = []
  let sites = 0
  for (const [site, e] of best) {
    if (!opts.force && (state.sites[site] ?? 0) >= e.at) continue
    cookies.push(...e.cookies); state.sites[site] = e.at; sites++
  }

  // Passwords: every Chrome profile, both its own and its Google account's store; the newest per site and username.
  const creds = new Map<string, { url: string; username: string; password: string; at: number }>()
  for (const p of profiles) for (const f of ['Login Data', 'Login Data For Account']) {
    const db = join(p.dir, f); if (!existsSync(db)) continue
    const rows = await query(db, () => 'select origin_url, signon_realm, username_value, hex(password_value) as pv, date_password_modified, date_created from logins where blacklisted_by_user = 0 and length(password_value) > 3').catch(() => [])
    for (const r of rows) {
      const url = String(r.origin_url || r.signon_realm || ''); if (!/^https?:\/\//i.test(url)) continue
      const password = decrypt(Buffer.from(String(r.pv), 'hex'), key); if (!password) continue
      const username = String(r.username_value ?? ''), at = Number(r.date_password_modified) || Number(r.date_created) || 0
      const k = `${String(r.signon_realm || url)}\n${username}`
      if (!creds.has(k) || creds.get(k)!.at < at) creds.set(k, { url, username, password, at })
    }
  }

  const cdp = await devtools(port)
  let setCookies = 0, setPasswords = 0
  try {
    for (let i = 0; i < cookies.length; i += 200) {
      const chunk = cookies.slice(i, i + 200)
      try { await cdp.send('Storage.setCookies', { cookies: chunk }); setCookies += chunk.length }
      catch { for (const c of chunk) { try { await cdp.send('Storage.setCookies', { cookies: [c] }); setCookies++ } catch {} } }
    }
    const todo = [...creds].map(([k, c]) => ({ k, ...c, h: createHash('sha256').update(`${k}\n${c.password}`).digest('hex').slice(0, 24) }))
      .filter(c => opts.force || state.passwords[c.k] !== c.h)
    if (todo.length) {
      // The browser's own password manager page adds them, so they are stored with its encryption.
      const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://password-manager/passwords', background: true })
      try {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
        for (let i = 0; i < 40; i++) {
          const r = await cdp.send('Runtime.evaluate', { expression: 'typeof chrome !== "undefined" && !!chrome.passwordsPrivate', returnByValue: true }, sessionId).catch(() => null)
          if (r?.result?.value) break
          await new Promise(res => setTimeout(res, 250))
        }
        const fn = async (list: { k: string; url: string; username: string; password: string }[]) => {
          const pp = (globalThis as any).chrome.passwordsPrivate
          const saved: any[] = await pp.getSavedPasswordList()
          const done: string[] = []
          for (const c of list) {
            const realm = c.k.split('\n')[0].replace(/\/$/, '')
            const have = saved.find(e => e.username === c.username && [e.urls?.signonRealm, e.urls?.link].some((u: string) => u && u.replace(/\/$/, '') === realm))
            try {
              if (have) await pp.changeCredential({ ...have, password: c.password })
              else await pp.addPassword({ url: c.url, username: c.username, password: c.password, note: '', useAccountStore: false })
              done.push(c.k)
            } catch {}
          }
          return done
        }
        const res = await cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${JSON.stringify(todo.map(({ k, url, username, password }) => ({ k, url, username, password })))})`, awaitPromise: true, returnByValue: true }, sessionId, 300_000)
        const done = new Set<string>(res?.result?.value ?? [])
        for (const c of todo) if (done.has(c.k)) { state.passwords[c.k] = c.h; setPasswords++ }
      } finally { await cdp.send('Target.closeTarget', { targetId }).catch(() => {}) }
    }
  } finally { cdp.close() }

  state.stamp = stamp; state.at = Date.now(); state.auto = true
  await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 })
  return { cookies: setCookies, passwords: setPasswords, bookmarks: false, sites, profile: opts.source ? profiles[0].name : `all ${profiles.length} Chrome profiles` }
}
