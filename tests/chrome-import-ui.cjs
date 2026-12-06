// Settings › General › Logins from Chrome: the picker starts on "All Chrome profiles" and the hint says new logins follow.
// After `npx electron-vite build`: TERMINAI_TEST_BUILD=1 npx electron tests/chrome-import-ui.cjs [screenshot.png]
const { app } = require('electron'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert/strict'), { execFile } = require('child_process')
const REPO = path.join(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terminai-chromeimp-')); app.setPath('userData', dir)
fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({ seenWelcome: true, tabs: [], voice: { enabled: false }, newTabAgent: 'none' }))
const delay = ms => new Promise(r => setTimeout(r, ms))
const waitFor = async (what, fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await delay(250) } throw new Error('timed out: ' + what) }
const cli = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(REPO, 'resources/terminai.cjs'), ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TERMINAI_CONTROL: path.join(dir, 'control.json') } }, (e, out, err) => e ? reject(new Error(err || e.message)) : resolve(String(out))))
app.on('browser-window-created', (_e, win) => win.webContents.once('did-finish-load', () => { void (async () => {
  const js = s => win.webContents.executeJavaScript(s)
  try {
    await waitFor('control', () => fs.existsSync(path.join(dir, 'control.json')), 10000)
    await cli('ui', 'settings', '--section', 'general')
    await waitFor('import row', () => js(`!!document.querySelector('.chrome-import')`), 10000)
    await waitFor('profiles', () => js(`!!document.querySelector('.chrome-import select') || document.querySelector('.chrome-import button') !== null`), 5000)
    await delay(800)
    const row = await js(`(() => { const el = document.querySelector('.chrome-import'); el.scrollIntoView({ block: 'center' }); const r = el.closest('.row, [class*=row]') || el.parentElement; return { text: r.innerText, select: document.querySelector('.chrome-import select')?.selectedOptions[0]?.text ?? null } })()`)
    assert.match(row.text, /follow by themselves/)
    if (row.select !== null) assert.equal(row.select, 'All Chrome profiles')
    await delay(400)
    if (process.argv[2]) fs.writeFileSync(process.argv[2], (await win.webContents.capturePage()).toPNG())
    console.log('ok', JSON.stringify(row.select))
    app.exit(0)
  } catch (e) { console.error('FAIL', e.message); app.exit(1) }
})() }))
require(path.join(REPO, 'out/main/index.js'))
