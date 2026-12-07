import { app, type BrowserWindow, type WebContents } from 'electron'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ptys from './pty'

/**
 * The window's renderer died three times on 07/12/2026 (16:16, 16:25, 17:37): in ten seconds it went from 200 MB to
 * 1.5 GB at full CPU, one long JavaScript call from a microtask, until V8 ran out of memory and the window stayed grey
 * with every shell still alive here in main. So: a dead renderer is reloaded at once (the shells replay into the new
 * page, as when the window is reopened from the Dock), and a renderer past a sane size has the JavaScript it is running
 * written down, so the next time names the function. Everything goes to <userData>/diag.
 */
const LIMIT_MB = Number(process.env.TERMINAI_RENDERER_LIMIT_MB) || 700 // 100-300 MB with ~27 tabs; it died at ~1.5 GB
const dir = (): string => join(app.getPath('userData'), 'diag')
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-')
function note(line: string): void {
  try { mkdirSync(dir(), { recursive: true }); appendFileSync(join(dir(), 'renderer.log'), `${new Date().toISOString()} ${line}\n`) } catch {}
}

/**
 * The debugger is attached at load, while the page is idle: once the runaway call is going, the renderer answers
 * nothing but the interrupting commands (a profiler started then only begins after the call ends, tested). Debugger.pause
 * is one of those: it stops the call where it is, and the paused event names the functions on the stack. Breakpoints
 * stay off, so a `debugger;` statement never stops the app, and every pause is resumed at once: a pause asked for while
 * nothing runs lands on the next statement, whenever that comes, and must never leave the window stopped.
 */
type Capture = { out: string[]; n: number }
let capture: Capture | null = null
const armed = new WeakSet<object>()
const scripts = new Map<string, string>()

async function arm(wc: WebContents): Promise<void> {
  const dbg = wc.debugger
  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
    if (!armed.has(dbg)) {
      armed.add(dbg)
      dbg.on('message', (_e, method, params: any) => {
        if (method === 'Debugger.scriptParsed') { if (params?.url) scripts.set(params.scriptId, String(params.url).split('/').pop()!); return }
        if (method !== 'Debugger.paused') return
        const c = capture
        if (c) {
          c.n++
          c.out.push(`stack ${c.n} (${params?.reason}):`)
          for (const f of params?.callFrames ?? []) c.out.push(`  ${f.functionName || '(anonymous)'}  ${scripts.get(f.location.scriptId) ?? f.location.scriptId}:${f.location.lineNumber + 1}:${f.location.columnNumber + 1}`)
        }
        void dbg.sendCommand('Debugger.resume').catch(() => {})
      })
      dbg.on('detach', () => armed.delete(dbg))
    }
    await dbg.sendCommand('Debugger.enable')
    await dbg.sendCommand('Debugger.setBreakpointsActive', { active: false })
  } catch (e) { note(`debugger not armed: ${(e as Error)?.message}`) }
}

/** Five stacks of whatever is running, half a second apart. Ending the call there was tried: the page died all the same. */
async function stacks(wc: WebContents, mb: number): Promise<void> {
  const dbg = wc.debugger, at = stamp()
  if (!dbg.isAttached()) { note('debugger not attached: no stacks'); return }
  const c: Capture = { out: [`${Math.round(mb)} MB`], n: 0 }
  capture = c
  for (let i = 0; i < 5; i++) {
    const before = c.n
    try { await dbg.sendCommand('Debugger.pause') } catch (e) { c.out.push(`pause failed: ${(e as Error)?.message}`); break }
    for (let t = 0; t < 15 && c.n === before; t++) await new Promise(r => setTimeout(r, 100))
    if (c.n === before) c.out.push(`(nothing running at try ${i + 1})`)
    await new Promise(r => setTimeout(r, 500))
  }
  capture = null
  try { writeFileSync(join(dir(), `renderer-${at}.stacks.txt`), c.out.join('\n') + '\n') } catch {}
  note(`stacks written: renderer-${at}.stacks.txt (${c.n} stacks)`)
}

export function watchRenderer(win: BrowserWindow): void {
  const wc = win.webContents
  let deaths: number[] = [], lastLook = 0
  wc.on('render-process-gone', (_e, d) => {
    note(`gone: ${d.reason} (exit ${d.exitCode})`)
    if (d.reason === 'clean-exit' || win.isDestroyed()) return
    // Dying again and again on load would only loop: after three in five minutes the window stays as it is.
    const now = Date.now(); deaths = deaths.filter(t => now - t < 300_000)
    if (deaths.length >= 3) { note('not reloading: third death in five minutes'); return }
    deaths.push(now)
    ptys.detachAll()
    setTimeout(() => { if (!win.isDestroyed()) wc.reload() }, 500)
  })
  wc.on('did-finish-load', () => void arm(wc))
  let busy = false
  const timer = setInterval(() => {
    if (win.isDestroyed()) { clearInterval(timer); return }
    if (busy) return
    const pid = wc.getOSProcessId()
    const mb = (app.getAppMetrics().find(p => p.pid === pid)?.memory?.workingSetSize ?? 0) / 1024
    // Once more if it keeps growing toward where it died, to see whether the same function is still at it.
    if (mb > LIMIT_MB && (Date.now() - lastLook > 600_000 || (mb > 2 * LIMIT_MB && Date.now() - lastLook > 20_000))) {
      lastLook = Date.now(); busy = true
      note(`renderer at ${Math.round(mb)} MB`)
      void stacks(wc, mb).finally(() => { busy = false })
    }
  }, 2000)
}
