import { readdir } from 'node:fs/promises'
import { app, BrowserWindow, Menu, ipcMain, dialog, shell, nativeTheme, protocol, net, clipboard, nativeImage, ClipboardItem, Notification, systemPreferences, desktopCapturer, session } from 'electron'
import { join, basename, resolve, sep, dirname, extname } from 'node:path'
import { createReadStream, existsSync, mkdirSync, writeFileSync, rmSync, readFileSync, renameSync, statSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { ProjectFiles, MEDIA_SCHEME, MEDIA_TYPES, mediaFile } from './project-files'
import { DEFAULT_WORKSPACE_URL } from '../shared/workspace'
import { workspaceState, workspaceLogin, workspaceLogout, workspaceRequest, workspaceTasks, workspaceWorklog, teamOf, workspaceHandoff, workspaceAttach, teamChat, teamChannels, teamSend, teamSignal, teamCall, teamCallSend, teamIce, teamFiles, teamFileChange, teamFileShare, teamUpload, teamFetch, teamImage, workspaceFetchFile, workspaceHasAccount, workspaceBrowserLoginStart, workspaceBrowserLoginWait, workspaceBrowserLoginCancel } from './workspace'
import { setupAssignedMcps } from './mcp-setup'
import { startUpdates, checkForUpdatesNow, updateReady, installUpdateNow } from './updates'
import { notice, noticesWindow, noticesList, noticesRead, noticesClear, noticesSound, noticesShown, playSound } from './notices'
import { botAsk, botList, botSave, botRemove, botTest } from './connections'
import { createBrowserPane } from './browser'
import { startBrowserBridge, registerBrowserMcp } from './browser-bridge'
import { createChromium } from './chromium'
import { agentGuide, todoMap, writeAgentGuide, registerLogHook } from './agent-guide'
import { startControl, controlReply, openCommandTab } from './control'
import { createTodos, DEFAULT_TASKS_REMOTE } from './todos'
import { workDay, today } from './worklog'
import { eduCheck, eduConnect, eduDisconnect, eduPreview, eduSetFolders, eduStatus, eduSync, startEduSync } from './edu'
import { createBridge, transcriptOf } from './teambridge'
import { askTab, asksPending } from './sideask'
import { readClean, sendClean } from './cleanview'
import { keepLocalFlow, localFlowStatus, setupLocalFlow } from './localflow'
import { backgroundAgents } from './bgagents'
import * as voiceChat from './voicechat'
import { memoryReport, watchMemory } from './memory'
import { watchRenderer } from './renderer-watch'
import { watchFullscreenOff } from './fullscreen-hint'
import { watchHousekeeping } from './housekeeping'
import { guardState, guardDetails, resumeGuard, restartGuard, watchGuard, pauseGuard, unpauseGuard } from './macguard'
import { memoryDetail, processInfo, stopProcess, storageReport } from './memoryDetail'
import { tabMode, defaultMode, repoOf, conversationMode } from './sharing'
import { createAccounts, chromeProfiles } from './accounts'
import * as ptys from './pty'
import { pauseTab, resumeTab, pausedTabs, forgetTab, endTab } from './pause'
import { watchCloud } from './cloud'
import * as store from './store'
import * as voice from './voice'
import { availableVoices } from './tts/say'
import {
  hasKey as hasElevenKey,
  listVoices as listElevenVoices,
  forgetKey as forgetElevenKey,
  KEYCHAIN_SERVICE,
} from './tts/elevenlabs'
import * as localTts from './tts/local'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
import { getTheme } from '../shared/themes'
import type { FolderMode, Prefs, Task, TaskInput, TaskScope, VoicePrefs } from '../shared/types'
import { isMemberKey } from '../shared/types'
import type { QuestionKind } from '../shared/questions'

/** Injected by electron-vite at build time; see electron.vite.config.ts. */
declare const __REPO_ROOT__: string

const openFiles = new Map<string,string>()
/** May this tab's agent bring a pane forward (Settings › Files/Browser open by themselves, or the tab's own choice)? */
function mayOpen(kind: 'files' | 'browser', tab?: string): boolean {
  const p = store.load(), own = tab ? p.tabs.find(t => t.ptyId === tab) : undefined
  const per = kind === 'files' ? own?.autoFiles : own?.autoBrowser
  return per ?? (kind === 'files' ? p.autoShowFiles : p.autoShowBrowser)
}
function queueOpenFile(path: string, tab?: string) {
  const id = crypto.randomUUID(); openFiles.set(id, resolve(path))
  // Not allowed to open by itself: the file waits in Files (a note says so) and the view stays where it is.
  const quiet = !!tab && !mayOpen('files', tab)
  if (app.isReady() && (!win || win.isDestroyed())) createWindow()
  if (win && !win.isDestroyed()) { win.webContents.send('project:open-request', id, quiet ? basename(path) : ''); if (!quiet) { win.show(); win.focus() } }
}
app.on('open-file', (event, path) => { event.preventDefault(); queueOpenFile(path) })
// terminai://signin from the website: sign in with it, then the window refreshes its account (and shows the tour once).
app.setAsDefaultProtocolClient('terminai')
let pendingLink = ''
async function openLink(link: string) {
  if (!app.isReady()) { pendingLink = link; return }
  if (!win || win.isDestroyed()) createWindow()
  win?.show(); win?.focus()
  // A sign-in link changes which account this Mac's chats go to, so it is never followed without the person saying so.
  const now = await workspaceState().catch(() => null), who = now?.signedIn ? now.identity?.user?.email || 'another account' : ''
  const ask = { type: 'question' as const, buttons: ['Cancel', 'Sign in'], defaultId: 0, cancelId: 0, message: 'Sign in to TerminAI Sync from this link?',
    detail: `${who ? `This Mac is signed in as ${who}: the link replaces that account. ` : ''}Shared and Only me chats are sent to the account that made the link. Continue only if you pressed “Open TerminAI” on the TerminAI website yourself, just now.` }
  const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, ask) : await dialog.showMessageBox(ask)
  if (response !== 1) return
  try { await workspaceHandoff(link); win?.webContents.send('workspace:signed-in'); void syncTodos() }
  catch (err) { dialog.showErrorBox('TerminAI could not sign in', err instanceof Error ? err.message : String(err)) }
}
app.on('open-url', (event, link) => { event.preventDefault(); void openLink(link) })
let win: BrowserWindow | null = null
let browser: ReturnType<typeof createBrowserPane> | null = null
// TerminAI Browser (our Chromium, for extensions): created once, it outlives window reloads.
let chromium: ReturnType<typeof createChromium> | null = null
/** Tracked so a voice clip can be attributed to the tab that likely produced it. */
// The menus and About panel say TerminAI; the data folder keeps the old package name, so nothing moves.
// Started from a TerminAI tab (a restart, `open -a`), the app would inherit that tab's settings: its proxy is the
// old relay, gone with the old app, and every git and network call would fail. Those belong to tabs, not to the app.
for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_EXTRA_CA_CERTS']) {
  if (/127\.0\.0\.1|localhost|clipwave-term/.test(process.env[name] ?? '')) delete process.env[name]
}
for (const name of Object.keys(process.env)) if (/^TERMINAI_(TAB_ID|WORKSPACE_ID|CONTROL|CLI|TASKS_DIR|TODO_DIR|ACCOUNTS)$/.test(name)) delete process.env[name]
const dataFolder = app.getPath('userData')
app.setName('TerminAI')
app.setPath('userData', dataFolder)
let activeTabId: string | null = null
/** Tabs MacGuard has paused (its last state): the team sees them as paused. */
let guardPaused = new Set<string>()
// Made in registerIpc; the control channel uses it too, for `terminai todo start|done|reopen|add|about`.
let todos: ReturnType<typeof createTodos>
let bridge: ReturnType<typeof createBridge> | null = null
// A failure in a background timer is logged, never shown as an error box every few seconds.
process.on('uncaughtException', err => console.error('[main] uncaught:', err))
/** The agents' global instructions: the real files only for the installed app, tests name theirs with CLAUDE_CONFIG_DIR and CODEX_HOME. */
function guideFiles(): string[] {
  const installed = app.getPath('userData') === join(app.getPath('appData'), 'clipwave-term')
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || (installed ? join(homedir(), '.claude') : '')
  const codexHome = process.env.CODEX_HOME || (installed ? join(homedir(), '.codex') : '')
  return [claudeHome && join(claudeHome, 'CLAUDE.md'), codexHome && join(codexHome, 'AGENTS.md')].filter(Boolean)
}
/** The terminai commands and the map of this Mac's To-do pages, at start and whenever the lists or the user change. */
function writeGuides(): void {
  const p = store.load(), page = todos?.list()
  const guide = agentGuide(todos ? todoMap(p.tasksUser, todos.pages(), { key: page?.me, members: page?.members }) : '', p.claudeInChromeBrowser)
  for (const file of guideFiles()) try { writeAgentGuide(file, guide) } catch (e) { console.error('[agent-guide]', e) }
  const claude = guideFiles().find(f => f.endsWith('CLAUDE.md'))
  if (claude) try { registerLogHook(join(dirname(claude), 'settings.json')) } catch (e) { console.error('[log-hook]', e) }
}

/** This person's key on the server's shared page: a partner's column, a member's u:<id>, or '' while a member's is not known yet. */
function teamKey(): string {
  const p = store.load()
  return p.tasksKey || (p.teamTasks ? p.tasksUser : '')
}
/**
 * A member who signs in gets the shared page: once the server says who they are (u:<id>, no partner column) their Mac
 * turns it on and goes through the server from then on. The partners' Macs (the page on, no member key) never change here.
 */
async function joinShared(): Promise<void> {
  const p = store.load()
  if (p.teamTasks && !p.tasksKey) return
  const page = await workspaceTasks.load(p.tasksKey, p.workspaceId).catch(() => null)
  if (!page || !isMemberKey(page.me) || (page.me === p.tasksKey && p.teamTasks)) return
  store.save({ teamTasks: true, tasksKey: page.me })
  writeGuides()
}
/** How a notice names the author of a change: the partners by name, a member by their first name. */
function memberName(key: string): string {
  if (key === 'ilai') return 'Ilai'
  if (key === 'livio') return 'Matteo'
  return todos?.list().members.find(m => m.key === key)?.name.trim().split(/\s+/)[0] || 'Someone'
}
/** A member's join first, then the sync: at start, every minute, and right after signing in. */
function syncTodos(): Promise<unknown> {
  return joinShared().catch(err => console.warn('[todos] join:', err?.message ?? err)).then(() => todos?.sync())
}

// Must run before app-ready, or the scheme is treated as opaque and <audio>
// refuses to seek within it.
protocol.registerSchemesAsPrivileged([
  {
    scheme: voice.AUDIO_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])

/** The video or audio file the Files pane is playing, by its token only; ranges, so the player can seek. */
function registerMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const file = mediaFile(new URL(request.url).pathname.slice(1))
    if (!file) return new Response('not found', { status: 404 })
    const size = (await stat(file)).size, type = MEDIA_TYPES[extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream'
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
    const start = range ? (range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))) : 0
    const end = range && range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    const body = Readable.toWeb(createReadStream(file, { start, end })) as unknown as BodyInit
    return new Response(body, { status: range ? 206 : 200, headers: { 'content-type': type, 'content-length': String(end - start + 1), 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) } })
  })
}

/** Serves only files that really live inside the voice cache directory. */
function registerAudioProtocol(): void {
  protocol.handle(voice.AUDIO_SCHEME, (request) => {
    const dir = voice.cacheDir()
    const name = basename(decodeURIComponent(new URL(request.url).pathname))
    const file = resolve(dir, name)
    if (file !== resolve(dir, basename(file)) || !file.startsWith(dir + sep)) {
      return new Response('forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(file).toString())
  })
}

// Test builds (TERMINAI_TEST_BUILD) run unseen unless TERMINAI_TEST_SHOW is set.
const HIDDEN_TESTS = !!process.env.TERMINAI_TEST_BUILD && !process.env.TERMINAI_TEST_SHOW

function createWindow(): void {
  const prefs = store.load()
  const theme = getTheme(prefs.theme)

  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 720,
    minHeight: 420,
    show: false,
    // Rounded, chromeless shell with the traffic lights floated over the rail.
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: theme.background,
    vibrancy: theme.dark ? 'under-window' : 'sidebar',
    visualEffectState: 'active',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // A summary must play the moment it arrives; there is no click to gate it on.
      autoplayPolicy: 'no-user-gesture-required',
    },
  })

  // App shell must never navigate into remote content with its privileged preload.
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-redirect', event => event.preventDefault())
  browser = createBrowserPane(win)
  watchRenderer(win)

  win.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(win!, { type: 'warning', buttons: ['Keep editing', 'Discard changes'], defaultId: 0, cancelId: 0, message: 'You have unsaved file changes.' })
    if (choice === 1) event.preventDefault()
  })
  win.on('enter-full-screen', () => win?.webContents.send('window:fullscreen', true))
  win.on('leave-full-screen', () => win?.webContents.send('window:fullscreen', false))
  // A test build must not take focus from the real app the user is typing in.
  // Test builds stay out of the way: never on screen, never the focus, whatever asks for it (a file shown, a link,
  // a notice clicked). TERMINAI_TEST_SHOW=1 to watch one.
  if (HIDDEN_TESTS) {
    win.webContents.setBackgroundThrottling(false)
    win.setPosition(-20000, -20000)
    for (const k of ['show', 'showInactive', 'focus', 'moveTop', 'maximize', 'setFullScreen'] as const) (win as any)[k] = () => {}
  }
  win.once('ready-to-show', () => process.env.TERMINAI_TEST_BUILD ? (process.env.TERMINAI_TEST_SHOW ? win?.showInactive() : undefined) : win?.show())

  // Links in terminal output open in the real browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // A file link is shown in Finder, never opened: any program can print a link, and opening it would start an app or a script.
    if (/^file:/i.test(url)) { try { shell.showItemInFolder(fileURLToPath(url)) } catch {} }
    // A team file sent by an agent: downloaded once, then shown in the Files pane.
    else if (/^terminai:\/\/file\/[\w-]+$/i.test(url)) { const id = url.split('/').pop()!; void bridge?.command({ action: 'download', id }).then((r: any) => { if (r?.path) queueOpenFile(r.path) }).catch(() => {}) }
    else void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  voice.startWatching(
    win.webContents,
    () => store.load().voice,
    () => ptys.liveIds().map((id) => ({ id, cwd: ptys.cwdOf(id), session: ptys.agentOf(id).sessionId || ptys.claudeSessionOf(id) })),
    tabDone,
  )
}

/**
 * After a restart brings a conversation back: Claude Code's "trust this folder?" screen is answered Yes (the folder
 * was already worked in), and a conversation that was mid-turn when TerminAI quit is told to carry on.
 */
const laterResume = new Map<string, { line: string; carryOn: boolean }>()
const claudeLine = (line: string) => /(^\S*claude\b|--(resume|continue)\b)/.test(line)
/** The work log's privacy for one conversation: the choice of the tab it runs in (or ran in, once closed), else its folder's. */
function modeOfConversation(cwd: string, id: string): FolderMode {
  const tab = ptys.liveIds().find(t => { const s = ptys.agentOf(t).sessionId; return !!s && id.endsWith(s) })
  return conversationMode(cwd, id, tab ? ptys.workspaceKeyOf(tab) : undefined)
}
function startAgent(id: string, line: string, resume?: { carryOn: boolean }): void {
  // A restored conversation's folder is marked trusted (it was when the conversation began). A folder Claude Code has
  // never run in keeps Claude's own "do you trust this folder" question: that question is what stops a cloned repo's hooks.
  const known = folderTrusted(ptys.cwdOf(id))
  if ((resume || store.load().autoTrust) && claudeLine(line)) trustFolder(ptys.cwdOf(id))
  // A restored tab starts on a clean screen with a line saying it is coming back, not blank.
  ptys.execWhenReady(id, resume && line ? `clear; printf '\\n  \\033[2mResuming conversation…\\033[0m\\n'; ${line}` : line)
  if (resume || claudeLine(line)) afterResume(id, resume?.carryOn === true, !!resume || known)
}
/** Opening a tab whose conversation waits since the restart starts it. */
function resumeLater(id: string): boolean {
  const job = laterResume.get(id)
  if (!job) return false
  laterResume.delete(id); stoppedByYou.delete(id); startAgent(id, job.line, { carryOn: job.carryOn }); return true
}
/**
 * Stop a conversation to free the Mac's memory (the Stop button on a tab, Livio's request): Claude Code or Codex exits,
 * the tab stays with its shell, asleep, and Resume (or opening the tab) brings the same conversation back with
 * `claude --resume <id>` / `codex resume <id>`. Pausing keeps the memory; this gives it back.
 */
const stoppedByYou = new Set<string>() // stopped with Stop: opening the tab does not bring it back, Resume does
async function stopTab(id: string): Promise<boolean> {
  const agent = ptys.agentOf(id); if (!agent.kind || !agent.alive) return false
  const sessionId = agent.sessionId || (agent.kind === 'claude' ? ptys.claudeSessionOf(id) : '')
  const line = await ptys.resumeCommandFor({ kind: agent.kind, sessionId, args: agent.args, cwd: ptys.cwdOf(id) })
  if (!line || !(await endTab(id))) return false
  laterResume.set(id, { line, carryOn: false }); stoppedByYou.add(id)
  for (let i = 0; i < 30 && ptys.agentOf(id).alive; i++) await new Promise(r => setTimeout(r, 250))
  ptys.execWhenReady(id, `clear; printf '\\n  \\033[2mStopped to free memory. Press Resume on the tab in the sidebar to bring this conversation back.\\033[0m\\n\\n'`)
  return true
}
/** A side conversation: the same conversation forked into a new tab, so it knows everything the original does and the original stays untouched. */
/** The name a tab shows in the sidebar. */
function nameOfTab(id: string): string { const t = store.load().tabs.find(x => x.ptyId === id); return t?.customTitle || t?.name || t?.title || basename(ptys.cwdOf(id)) || 'Session' }
/**
 * A side conversation: a new, empty conversation of the same agent with the same launch flags, in the same folder, that
 * takes the partner's message instead of the conversation it was sent to. It asks that one with `terminai ask` when it
 * needs to (src/main/sideask.ts), so the conversation you are directing is never typed into mid-turn.
 */
async function sideTab(id: string, name: string): Promise<string | null> {
  const agent = ptys.agentOf(id); if (!agent.kind) return null
  // No session id and no folder: a new conversation, not a resume (nor Codex's "latest thread here").
  const line = await ptys.resumeCommandFor({ kind: agent.kind, sessionId: '', args: agent.args, fresh: true })
  const opened = await openCommandTab(ptys.cwdOf(id), name.slice(0, 100), line, true).catch(() => null) as { id?: string } | null
  const tab = opened?.id; if (!tab) return null
  // Ready for the message once the agent waits for input (as `terminai send` waits).
  for (let i = 0; i < 120 && !(ptys.agentOf(tab).alive && ptys.statusOf(tab) === 'waiting'); i++) await new Promise(r => setTimeout(r, 500))
  await new Promise(r => setTimeout(r, 1500))
  return tab
}
/**
 * A requests session: one Claude Code conversation per teammate ("✉ Matteo's requests"), in the home folder or the one set in
 * Sync, that takes that teammate's (and their agents') requests one at a time (teambridge.ts), so no conversation of yours is
 * typed into. Opened the first time a request comes and reused; each day starts a fresh one and the old one is hidden
 * (still in the sidebar under its folder). It reaches your other conversations only through `terminai ask`, Shared ones only.
 */
const requestsOpening = new Map<string, Promise<string | null>>()
/** Test builds only: TERMINAI_TEST_TEAM = {"url","token","company"} of a local manager server. */
function testTeam(): { id: string; call: (path: string, method?: string, body?: unknown) => Promise<any> } | null {
  let t: { url?: string; token?: string; company?: string } = {}
  try { t = JSON.parse(process.env.TERMINAI_TEST_TEAM || '{}') } catch {}
  if (!t.url?.startsWith('http://127.0.0.1:') || !t.token || !t.company) return null
  return { id: t.company, call: async (path, method = 'GET', body) => {
    const r = await fetch(t.url + path, { method, headers: { Authorization: `Bearer ${t.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    const data = await r.json().catch(() => ({})); if (!r.ok) throw Error(data.error || `HTTP ${r.status}`); return data
  } }
}
function isRequestsTab(id: string): boolean { return store.load().requestKeys.includes(ptys.workspaceKeyOf(id)) }
function requestsTab(sender: string, name: string): Promise<string | null> {
  const day = today(), rec = store.load().requestSessions[sender]
  const live = rec ? ptys.liveIds().find(id => ptys.workspaceKeyOf(id) === rec.key) : undefined
  // Today's, or yesterday's while it is still busy with a request (it finishes that one first).
  if (live && (rec!.day === day || ptys.statusOf(live) === 'working' || asksPending(live) > 0)) return Promise.resolve(live)
  const opening = requestsOpening.get(sender); if (opening) return opening
  const job = (async () => {
    const first = name.trim().split(/\s+/)[0] || 'Teammate'
    const folder = store.load().requestsFolder, cwd = folder && existsSync(folder) ? folder : homedir()
    trustFolder(cwd)
    const line = (process.env.TERMINAI_TEST_BUILD && process.env.TERMINAI_TEST_REQUESTS_COMMAND) || await ptys.resumeCommandFor({ kind: 'claude', sessionId: '', args: ['--dangerously-skip-permissions'], fresh: true })
    const opened = await openCommandTab(cwd, `✉ ${first}'s requests`, line, true).catch(() => null) as { id?: string } | null
    const tab = opened?.id; if (!tab) return null
    afterResume(tab, false, true)
    const key = ptys.workspaceKeyOf(tab), p = store.load()
    store.save({ requestSessions: { ...p.requestSessions, [sender]: { key, day } }, requestKeys: [...p.requestKeys.filter(k => k !== key), key] })
    // Yesterday's stays in the sidebar, hidden under its folder.
    if (live && win && !win.isDestroyed()) win.webContents.send('tab:request', { reqId: `hide-${Date.now()}`, kind: 'hide', input: { id: live } })
    for (let i = 0; i < 120 && !(ptys.agentOf(tab).alive && ptys.statusOf(tab) === 'waiting'); i++) await new Promise(r => setTimeout(r, 500))
    await new Promise(r => setTimeout(r, 1500))
    return tab
  })().finally(() => requestsOpening.delete(sender))
  requestsOpening.set(sender, job)
  return job
}
/** Claude Code has run here before with the folder trusted, or it is the person's own home folder. */
function folderTrusted(cwd: string): boolean {
  if (cwd === homedir()) return true
  try { return JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8')).projects?.[cwd]?.hasTrustDialogAccepted === true } catch { return false }
}
function afterResume(id: string, carryOn: boolean, answerTrust = true): void {
  const started = Date.now()
  let nudged = false, quietSince = 0, trusted = false
  const tick = () => {
    if (nudged || Date.now() - started > 120_000 || !ptys.liveIds().includes(id)) return
    // Claude Code asks again in the home folder whatever its settings say. Choose option 1 by its number, so a
    // highlight resting on "No, exit" cannot pick the wrong one; only when option 1 is the trust answer.
    if (answerTrust && !trusted && /1\.\s*Yes, I trust this folder/.test(ptys.bufferOf(id).slice(-3000))) { trusted = true; ptys.write(id, '1'); setTimeout(tick, 1500); return }
    const agent = ptys.agentOf(id), status = ptys.statusOf(id)
    if (carryOn && agent.alive && status === 'waiting' && Date.now() - started > 6000) {
      if (!quietSince) quietSince = Date.now()
      if (Date.now() - quietSince > 3000) {
        nudged = true
        ptys.write(id, '\x1b[200~TerminAI restarted while you were working: continue where you left off.\x1b[201~')
        setTimeout(() => ptys.write(id, '\r'), 400)
        return
      }
    } else quietSince = 0
    setTimeout(tick, 700)
  }
  if (carryOn) setTimeout(tick, 1500)
}
/**
 * Claude Code asks "do you trust this folder?" the first time it runs in one; a tab coming back after a restart was
 * already working there, so the folder is marked trusted in ~/.claude.json before it starts (never by pressing keys:
 * the menu's highlighted answer is not always Yes).
 */
function trustFolder(cwd: string): void {
  const file = join(homedir(), '.claude.json')
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'))
    const p = (d.projects ??= {})[cwd] ??= {}
    if (p.hasTrustDialogAccepted === true) return
    p.hasTrustDialogAccepted = true
    writeFileSync(`${file}.terminai-tmp`, JSON.stringify(d, null, 2), { mode: 0o600 }); renameSync(`${file}.terminai-tmp`, file)
  } catch (e) { console.warn('[resume] could not mark the folder trusted:', e instanceof Error ? e.message : e) }
}

/** A conversation finished a turn: a notice naming its tab with the one-line summary; a click opens that tab. */
/** macOS's notification permission for TerminAI (resources/notify.node): Electron itself never asks for it. */
type NotifyPermission = 'authorized' | 'denied' | 'provisional' | 'notDetermined' | 'other' | 'unavailable'
let notifyModule: { status: () => Promise<NotifyPermission>; ask: () => Promise<NotifyPermission> } | null | undefined
function notifyPermission(ask = false): Promise<NotifyPermission> {
  if (notifyModule === undefined) {
    try { notifyModule = require(app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'notify.node') : join(__dirname, '../../resources/notify.node')) }
    catch (e) { console.warn('[notify]', e instanceof Error ? e.message : e); notifyModule = null }
  }
  if (!notifyModule) return Promise.resolve('unavailable')
  return Promise.race([ask ? notifyModule.ask() : notifyModule.status(), new Promise<NotifyPermission>(r => setTimeout(() => r('other'), 120_000))])
}

function tabDone(tabId: string, text: string): void {
  if (!win || win.isDestroyed()) return
  const tab = store.load().tabs.find(t => t.ptyId === tabId)
  const name = tab?.customTitle || tab?.name || tab?.title || basename(ptys.cwdOf(tabId)) || 'Session'
  const looking = win.isFocused() && activeTabId === tabId
  // In the notification center always (already read when you are looking at that tab); on macOS only when you are not.
  notice('done', name, text, { tab: tabId }, looking)
  if (!Notification.isSupported() || !store.load().doneNotices || looking) return
  const note = new Notification({ title: `Done · ${name}`, body: text.length > 220 ? `${text.slice(0, 217)}…` : text, silent: true })
  note.on('click', () => {
    if (!win || win.isDestroyed()) return
    win.show(); win.focus()
    win.webContents.send('tab:request', { reqId: `notice-${Date.now()}`, kind: 'focus', input: { id: tabId } })
  })
  note.show()
}

let crashedLastRun = false
const aliveMarker = () => join(app.getPath('userData'), 'running.marker')
if (HIDDEN_TESTS) { (app as any).focus = () => {}; if (process.platform === 'darwin') { app.setActivationPolicy('accessory'); app.dock?.hide() } }
app.whenReady().then(() => {
  // Screen sharing in calls: macOS's own picker where it has one, else the main screen.
  // Sharing the screen in a call. Without Screen Recording permission macOS lets an app capture only its own windows, so
  // the others saw TerminAI and nothing else: ask for it, open the right Settings page and tell the call why.
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    if (process.platform === 'darwin' && app.isPackaged && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
      if (win && !win.isDestroyed()) win.webContents.send('screen:permission')
      return cb({})
    }
    void desktopCapturer.getSources({ types: ['screen', 'window'] }).then(s => cb(s[0] ? { video: s[0] } : {})).catch(() => cb({}))
  }, { useSystemPicker: true })
  if (pendingLink) setTimeout(() => void openLink(pendingLink), 1500)
  // Electron's own menu, plus Check for Updates… under TerminAI.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: 'about' }, { label: 'Check for Updates…', click: () => void checkForUpdatesNow(win) }, { type: 'separator' },
      { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]))
  // The first launch after installing: macOS shows its Allow question for TerminAI's notifications once.
  if (!process.env.TERMINAI_TEST_BUILD) setTimeout(() => void notifyPermission().then(p => { if (p === 'notDetermined') void notifyPermission(true) }), 8000)
  noticesWindow(() => win)
  // Settings › General › Claude in Chrome by default: Claude Code's own setting, turned on once (what /chrome calls
  // "Enabled by default"), so every new conversation can use the browser without the --chrome flag.
  const chromeDefault = () => { if (!store.load().chromeByDefault) return
    const file = join(homedir(), '.claude.json')
    try { const d = JSON.parse(readFileSync(file, 'utf8')); if (d.claudeInChromeDefaultEnabled === true) return
      d.claudeInChromeDefaultEnabled = true; writeFileSync(`${file}.terminai-tmp`, JSON.stringify(d, null, 2), { mode: 0o600 }); renameSync(`${file}.terminai-tmp`, file) } catch {} }
  if (!process.env.TERMINAI_TEST_BUILD) chromeDefault()
  // The window shows each new notice as a card (top right); with the window hidden or minimised only an allowed macOS
  // notification can show it, so the sound plays only then.
  let macShows = false
  const checkMac = () => void notifyPermission().then(p => { macShows = p === 'authorized' || p === 'provisional' }).catch(() => {})
  checkMac(); setInterval(checkMac, 60_000)
  noticesShown(() => (!!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) || macShows)
  noticesSound(kind => store.load().sounds?.[kind as keyof Prefs['sounds']] !== false, kind => store.load().soundNames?.[kind as keyof Prefs['sounds']])
  appIpc.handle('sound:test', (_e, kind: unknown, name: unknown) => { playSound(String(kind), true, typeof name === 'string' ? name : undefined); return true })
  startUpdates(() => win, { night: () => store.load().nightUpdates, busy: () => ptys.liveIds().some(id => ['working', 'question'].includes(ptys.statusOf(id))) })
  // Livio's earlier build marked a run with `alive`; one left behind is a crash of that build, read once and dropped.
  const legacyMarker = join(app.getPath('userData'), 'alive')
  crashedLastRun = existsSync(aliveMarker()) || existsSync(legacyMarker)
  rmSync(legacyMarker, { force: true })
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(aliveMarker(), String(process.pid))
  registerAudioProtocol()
  registerMediaProtocol()
  chromium = createChromium(() => win, () => { const s = store.load(); return { profile: s.browserProfile, idleClose: s.browserIdleClose, useIt: s.claudeInChromeBrowser !== 'chrome' } })
  if (app.isPackaged) keepLocalFlow()
  if (!process.env.TERMINAI_TEST_BUILD) void chromium.registerMcp()
  // TerminAI Browser starts hidden a little after launch (only once it is installed), so its pane opens instantly.
  if (!process.env.TERMINAI_TEST_BUILD && store.load().browserAtLaunch) setTimeout(() => void chromium?.prewarm().catch(() => {}), 8000)
  registerIpc()
  createWindow()
  // Local command channel for the terminal tabs, used by resources/terminai.cjs.
  void startControl(app.getPath('userData'), { update: async restart => {
    if (restart) return installUpdateNow() ? { restarting: updateReady() } : { restarting: false, status: await checkForUpdatesNow(win, true) }
    return { version: app.getVersion(), ready: updateReady() || null, status: updateReady() ? `TerminAI ${updateReady()} is downloaded: terminai update --restart installs it.` : await checkForUpdatesNow(win, true) }
  }, askGrok: async a => {
      const tab = typeof a.tab === 'string' && ptys.liveIds().includes(a.tab) ? a.tab : activeTabId ?? ''
      const saved = store.load().tabs.find(t => t.ptyId === tab)
      const session = tab && bridge ? bridge.conversationFor(tab) : null
      const r = await botAsk(a.question, a.agent, a.bot, saved?.customTitle || saved?.name || saved?.title || 'TerminAI session', session)
      // A reply-only bot may now answer into this conversation (for 30 minutes).
      if (r.keyId && session && bridge) await bridge.asked(r.keyId, session).catch(() => {})
      return { ok: r.ok, bot: r.bot, note: r.note }
    }, askTab: (a) => {
      if (typeof a.tab !== 'string' || !ptys.liveIds().includes(a.tab)) throw new Error('Run terminai ask from a TerminAI tab.')
      return askTab({ from: a.tab, to: a.id, question: a.text, fromName: nameOfTab(a.tab), toName: nameOfTab(a.id), transcript: transcriptOf, wake: id => resumeLater(id) })
    }, restricted: id => isRequestsTab(id), sharedTab: id => tabMode(ptys.workspaceKeyOf(id), ptys.cwdOf(id)) === 'shared',
    wake: id => resumeLater(id), window: () => win, activeTab: () => activeTabId, focused: (id) => { activeTabId = id }, show: queueOpenFile,
    team: (a) => { if (!bridge) throw new Error('Not ready yet'); return bridge.command(a) },
    browser: async (a) => {
      if (!chromium) throw new Error('Not ready yet')
      const url = typeof a?.url === 'string' && a.url ? a.url : undefined, now = await chromium.current()
      if (a?.action === 'status' || now.state === 'downloading') return now
      // An agent may be kept from bringing the browser pane forward (Settings, or the tab's own choice): it still opens, out of sight.
      const quiet = typeof a?.tab === 'string' && !mayOpen('browser', a.tab)
      if (now.state === 'installed' || now.state === 'running') return chromium.open(url, quiet)
      // A first start downloads the browser (about 160 MB): answer at once, it opens when the download is done.
      void chromium.open(url, quiet).catch(() => {})
      return { ...chromium.status(), message: 'Downloading TerminAI Browser; it opens by itself when ready. terminai browser status shows the progress.' }
    },
    log: {
      day: async (day) => {
        const d = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today(), user = store.load().tasksUser
        const people = user ? await workspaceWorklog.get(teamKey(), d).catch(() => null) : null
        return { day: d, people: { ...(people ?? {}), ...(user ? { [store.load().tasksKey || user]: await workDay(d, user, store.load().worklogSkip) } : {}) } }
      },
      // No hand-off of the other conversations' work any more: it put their content into every conversation. Each
      // conversation keeps its own To-do instead (the agent guide: a task per request, checked at the end).
      hook: async () => ({}),
    },
    todo: { track: (action, query, session) => todos.track(action, query, session), add: (to, title, note, tags) => todos.addTo(to, title, note, tags), tag: (query, changes) => todos.retag(query, changes), request: (title, note, urgent) => todos.request(title, note, urgent), answer: (q, ok, reply) => todos.answer(q, ok, reply, 'ai'), about: (list, text) => todos.describeList(list, text, true) } })
    .then((control) => app.once('before-quit', control.close))
    .catch((err) => console.error('[control] could not start:', err))
  void (async()=>{
    const directory=app.getPath('userData'),script=join(directory,'browser-mcp.cjs')
    await copyFile(app.isPackaged?join(app.getAppPath(),'resources/browser-mcp.cjs'):join(__dirname,'../../resources/browser-mcp.cjs'),script)
    // node cannot run a script inside app.asar from a shell, so every PTY gets a real copy on PATH.
    // `terminai` is a small shell script: Node.js runs terminai.cjs when the Mac has it, otherwise TerminAI's own binary does
    // (ELECTRON_RUN_AS_NODE), so the command works on a new Mac without Node installed (13/11: Fritz's agent could not reply).
    const cli=join(directory,'bin','terminai'),js=join(directory,'bin','terminai.cjs')
    await mkdir(join(directory,'bin'),{recursive:true})
    await copyFile(app.isPackaged?join(app.getAppPath(),'resources/terminai.cjs'):join(__dirname,'../../resources/terminai.cjs'),js)
    const q=(v:string)=>`'${v.replace(/'/g,`'\\''`)}'`
    await writeFile(cli,`#!/bin/sh\nif command -v node >/dev/null 2>&1; then exec node ${q(js)} "$@"; fi\nELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} ${q(js)} "$@"\n`)
    await chmod(cli,0o755)
    const bridge=await startBrowserBridge(directory,async(command,args,owner)=>{
      if(!browser||!win||win.isDestroyed())throw Error('Open the TerminAI window to browse.')
      const known=store.load().tabs.some(tab=>(tab.browserKey||tab.ptyId)===owner)
      if(!known)throw Error('Unknown TerminAI coding session. Reopen the terminal tab.')
      return browser.automate(command,args,owner)
    })
    app.once('will-quit',bridge.close)
    // Only the installed app, with its default data folder, may write the user's real Codex config:
    // tests and the test build point userData elsewhere and must pass CODEX_HOME explicitly.
    const codexHome=process.env.CODEX_HOME||(directory===join(app.getPath('appData'),'clipwave-term')?join(homedir(),'.codex'):'')
    if(codexHome)registerBrowserMcp(join(codexHome,'config.toml'),process.execPath,script,join(directory,'browser-bridge.json'))
    // The terminai commands in the agents' own global instructions, the same way.
    writeGuides()
  })().catch(()=>{console.error('Embedded browser MCP setup needs attention. See the browser setup guide.')})

  // A click on the Dock icon brings the window to you: restored if minimised, shown if hidden, on top and focused
  // (it used to do nothing while the window existed somewhere behind other apps or on another desktop).
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) return void createWindow()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    app.focus({ steal: true }); win.focus()
  })
})

app.on('window-all-closed', () => {
  voice.stopWatching()
  if (process.platform !== 'darwin') {
    ptys.killAll()
    app.quit()
    return
  }
  // On macOS closing the window is not quitting. Leave every shell running and
  // only drop the window binding: reopening from the Dock then adopts the same
  // sessions, mid-command and mid-conversation, instead of restarting them.
  ptys.detachAll()
})

// Quitting waits (at most 2 s) for the shells to finish exiting: an exit event that lands while Electron tears the
// process down throws inside node-pty and macOS reports TerminAI as crashed (every crash report since 2 Nov).
let shellsGone = false, quitting = false
app.on('before-quit', event => {
  if (shellsGone) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  // Persist the last main-process identity before killing PTYs. Renderer polling
  // may not have saved the latest /new or /resume yet.
  const prefs = store.load()
  store.save({ tabs: prefs.tabs.map(tab0 => {
    const tab = { ...tab0, open: !!tab0.ptyId && tab0.ptyId === activeTabId }
    if (!tab.ptyId) return tab
    const agent = ptys.agentOf(tab.ptyId)
    return agent.kind ? { ...tab, agent: agent.kind, agentSession: agent.sessionId || tab.agentSession, agentArgs: agent.args, wasWorking: agent.alive && ptys.statusOf(tab.ptyId) === 'working', wasAlive: agent.alive } : { ...tab, wasWorking: false, wasAlive: false }
  }) })
  voice.stopWatching()
  ptys.killAll()
  const until = Date.now() + 2000
  const done = () => { if (ptys.exitsPending() && Date.now() < until) { setTimeout(done, 50); return } setTimeout(() => { shellsGone = true; app.quit() }, 150) }
  done()
})

// Every privileged channel accepts only the app shell's main frame, never a
// remote browser view or a subframe. Keep this boundary when adding channels.
function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
}
const appIpc = {
  handle(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error('Untrusted IPC sender')
      return handler(event, ...args)
    })
  },
  on(channel: string, handler: (event: Electron.IpcMainEvent, ...args: any[]) => void) {
    ipcMain.on(channel, (event, ...args) => { if (trusted(event)) handler(event, ...args) })
  },
}

function registerIpc(): void {
  appIpc.handle('workspace:open-manager', () => shell.openExternal(DEFAULT_WORKSPACE_URL))
  appIpc.handle('workspace:state', () => workspaceState())
  appIpc.handle('workspace:has-account', () => workspaceHasAccount())
  appIpc.handle('workspace:browser-login-start', (_event, url) => workspaceBrowserLoginStart(url))
  appIpc.handle('workspace:browser-login-wait', async () => { const state = await workspaceBrowserLoginWait(); void syncTodos(); return state })
  appIpc.handle('workspace:browser-login-cancel', () => workspaceBrowserLoginCancel())
  appIpc.handle('workspace:login', async (_event, input) => { const state = await workspaceLogin(input); void syncTodos(); return state })
  appIpc.handle('workspace:logout', () => workspaceLogout())
  appIpc.handle('workspace:request', (_event, path, method, body) => workspaceRequest(path, method, body))
  appIpc.handle('workspace:attach', (_event, note, file) => workspaceAttach(note, file))
  appIpc.handle('team:chat', (_e, company, after, typing, pending, channel) => teamChat(company, after, typing, pending, channel))
  appIpc.handle('team:channels', (_e, company) => teamChannels(company))
  appIpc.handle('team:send', (_e, company, body, fileId, channel) => teamSend(company, body, fileId, channel))
  appIpc.handle('team:signal', (_e, company, kind) => teamSignal(company, kind))
  appIpc.handle('team:call', (_e, company, after) => teamCall(company, after))
  appIpc.handle('team:call-send', (_e, company, signal) => teamCallSend(company, signal))
  appIpc.handle('team:ice', (_e, company) => teamIce(company))
  // Calls ask macOS for the microphone and camera the first time; true when allowed.
  appIpc.handle('team:media-access', async (_e, video: unknown) => {
    if (process.platform !== 'darwin' || !app.isPackaged) return true
    const mic = await systemPreferences.askForMediaAccess('microphone')
    const cam = video === true ? await systemPreferences.askForMediaAccess('camera') : true
    return mic && cam
  })
  appIpc.handle('team:call-notify', (_e, title: unknown, body: unknown) => {
    notice('chat', String(title), String(body), { open: 'chat' })
    if (!Notification.isSupported()) return false
    const n = new Notification({ title: String(title).slice(0, 120), body: String(body).slice(0, 300), silent: true })
    n.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.focus(); win.webContents.send('teamchat:open') })
    n.show(); return true
  })
  // Onboarding › Your agents: which of Claude Code and Codex this Mac has, and a tab that installs the missing ones.
  appIpc.handle('agents:status', () => {
    const dirs = [...(process.env.PATH ?? '').split(':'), join(homedir(), '.local/bin'), join(homedir(), '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.npm-global/bin')]
    const has = (bin: string) => dirs.some(d => { try { return !!d && statSync(join(d, bin)).isFile() } catch { return false } })
    // Claude in Chrome: the extension in any Chrome profile (or Claude Code already saw it).
    const chromeDir = join(homedir(), 'Library/Application Support/Google/Chrome')
    let chrome = false
    try { chrome = readdirSync(chromeDir).some(p => existsSync(join(chromeDir, p, 'Extensions', 'fcoeoabgfenejglbffodgkkbkcdhcgfn'))) } catch {}
    try { chrome ||= JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8')).cachedChromeExtensionInstalled === true } catch {}
    return { claude: has('claude'), codex: has('codex'), chrome, chromeApp: existsSync('/Applications/Google Chrome.app') }
  })
  appIpc.handle('agents:install', async (_e, which: unknown) => {
    // The Chrome extension cannot be installed for you: Chrome opens at its page, where one click on "Add to Chrome" does it.
    if (Array.isArray(which) && which.includes('chrome')) execFile('/usr/bin/open', ['-a', 'Google Chrome', 'https://chromewebstore.google.com/detail/fcoeoabgfenejglbffodgkkbkcdhcgfn'], () => {})
    const want = Array.isArray(which) ? which.filter((w): w is 'claude' | 'codex' => w === 'claude' || w === 'codex') : []
    if (!want.length) return true
    if (!want.length) return false
    // Claude Code's official installer (no Node needed); Codex through Homebrew when present, else npm.
    // Claude Code lands in ~/.local/bin: its own terminal (and Terminal.app) find it only once that is in ~/.zshrc.
    const pathLine = `grep -qs '.local/bin' ~/.zshrc || echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`
    const steps = want.map(w => w === 'claude' ? `curl -fsSL https://claude.ai/install.sh | bash && ${pathLine} && export PATH="$HOME/.local/bin:$PATH"`
      : 'if command -v brew >/dev/null; then brew install codex; else npm install -g @openai/codex; fi')
    const cmd = `${steps.join(' && ')} && echo && echo "Done. Type ${want.includes('claude') ? 'claude' : 'codex'} to sign in and start."`
    await openCommandTab(homedir(), want.length > 1 ? 'Installing Claude Code and Codex' : want[0] === 'claude' ? 'Installing Claude Code' : 'Installing Codex', cmd, false)
    return true
  })
  // Onboarding and Settings › Voice: "Set up voice dictation" installs LocalFlow and its speech model (src/main/localflow.ts).
  appIpc.handle('localflow:status', () => localFlowStatus())
  appIpc.handle('localflow:setup', () => { void setupLocalFlow(); return true })
  appIpc.handle('localflow:pane', (_e, which: unknown) => shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${which === 'microphone' ? 'Privacy_Microphone' : 'Privacy_Accessibility'}`))
  appIpc.handle('team:files', (_e, company) => teamFiles(company))
  appIpc.handle('team:file-change', (_e, company, id, change) => teamFileChange(company, id, change))
  appIpc.handle('team:file-share', (_e, company, id, on) => teamFileShare(company, id, on))
  appIpc.handle('team:upload', (_e, company, path, access, products, chat, folder) => teamUpload(company, path, access, products, chat === true, undefined, typeof folder === 'string' ? folder : undefined))
  appIpc.handle('team:image', (_e, company, id, name) => teamImage(company, id, name))
  // A team file dragged from the chat onto a tab: downloaded once, its path is what the tab gets.
  appIpc.handle('team:fetch', (_e, company, id, name) => teamFetch(company, id, name))
  appIpc.handle('team:open', async (_e, company, id, name, how) => { const path = await teamFetch(company, id, name); if (how === 'reveal') shell.showItemInFolder(path); else if (how === 'pane') queueOpenFile(path); else await shell.openPath(path) })
  // A chat message as a Mac notification; clicking it opens the chat. Returns false when macOS has them off.
  appIpc.handle('notify:permission', (_e, ask: unknown) => notifyPermission(ask === true))
  appIpc.handle('team:notify', async (_e, title: unknown, body: unknown) => {
    if (String(title) !== 'TerminAI') notice('chat', String(title), String(body), { open: 'chat' })
    if (!Notification.isSupported() || !['authorized', 'provisional'].includes(await notifyPermission())) return false
    const n = new Notification({ title: String(title).slice(0, 120), body: String(body).slice(0, 300), silent: true })
    n.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.focus(); win.webContents.send('teamchat:open') })
    n.show(); return true
  })
  // Reading each folder once makes macOS ask for it (Files and Folders); true where TerminAI may read it.
  appIpc.handle('app:ask-folders', async () => Object.fromEntries(await Promise.all(['Downloads', 'Documents', 'Desktop'].map(async name => {
    try { await readdir(join(homedir(), name)); return [name, true] } catch { return [name, false] } }))))
  appIpc.handle('notices:list', () => noticesList())
  appIpc.handle('notices:read', (_e, ids) => noticesRead(ids))
  appIpc.handle('notices:clear', () => noticesClear())
  appIpc.handle('bots:list', () => botList())
  appIpc.handle('bots:save', (_e, v) => botSave(v))
  appIpc.handle('bots:remove', (_e, id) => botRemove(id))
  appIpc.handle('bots:test', (_e, id) => botTest(id))
  // ManyMotions for Education: coding sessions into the student's provenance record (edu.ts)
  appIpc.handle('edu:status', () => eduStatus())
  appIpc.handle('edu:check', (_e, code, base) => eduCheck(code, base))
  appIpc.handle('edu:connect', (_e, v) => eduConnect(v))
  appIpc.handle('edu:folders', (_e, folders) => eduSetFolders(folders))
  appIpc.handle('edu:disconnect', () => eduDisconnect())
  appIpc.handle('edu:preview', () => eduPreview())
  appIpc.handle('edu:sync', () => eduSync(Date.now(), true))
  appIpc.handle('edu:pick-folder', async () => win ? (await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: homedir(), message: 'Choose a folder whose Claude Code and Codex sessions count for your course' })).filePaths[0] ?? null : null)
  startEduSync()
  appIpc.handle('app:notification-settings', () => shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension'))
  appIpc.handle('team:pick', async () => win ? (await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] })).filePaths : [])
  appIpc.handle('workspace:pick-files', async () => win ? (await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] })).filePaths : [])
  appIpc.handle('workspace:open-file', async (_event, note, fileId, name, reveal) => {
    const path = await workspaceFetchFile(note, fileId, name)
    if (reveal) shell.showItemInFolder(path); else queueOpenFile(path)
  })
  appIpc.handle('workspace:setup-tools', async (_event, companyId: string) => {
    if (typeof companyId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(companyId)) throw new Error('Choose a company.')
    const response = await workspaceRequest(`/api/companies/${companyId}/catalog`)
    const catalog = Array.isArray(response) ? response : response.items ?? response.catalog ?? []
    return setupAssignedMcps(catalog.filter((row: any) => row.assigned === true).map((row: any) => row.id))
  })
  const projectFiles = new ProjectFiles()
  appIpc.handle('project:choose', async () => {
    const result = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], title: 'Choose project folder to view' })
    return result.canceled ? null : projectFiles.selectRoot(result.filePaths[0])
  })
  appIpc.handle('project:pending', () => [...openFiles.keys()][0] || null)
  appIpc.handle('project:open', async (_event, id: string) => {
    const path = openFiles.get(id); if (!path) throw Error('File request expired.')
    await projectFiles.selectRoot(dirname(path))
    const listing = await projectFiles.list(''), preview = await projectFiles.preview(basename(path))
    openFiles.delete(id); return { listing, preview }
  })
  appIpc.handle('project:list', (_event, path: string) => projectFiles.list(path))
  appIpc.handle('project:save', (_event, path: string, content: string, version: string) => projectFiles.save(path, content, version))
  appIpc.handle('project:preview', (_event, path: string) => projectFiles.preview(path))
  // Only from the pane's own button: an app outside TerminAI when the user asks for one.
  // Finder's right-click menu for an entry of the Files pane (or the folder itself when `background`). Actions that
  // need a name typed (rename, new file, new folder) come back to the pane; the rest happen here.
  appIpc.handle('project:menu', async (event, path: string, directory: boolean, background: boolean) => {
    const full = await projectFiles.resolved(path), name = basename(full), owner = BrowserWindow.fromWebContents(event.sender)
    const folder = directory ? path : dirname(path) === '.' ? '' : dirname(path)
    return new Promise<{ action: string; path?: string } | null>(resolve => {
      let chosen: { action: string; path?: string } | null = null
      const act = (work: () => unknown, after: (value: any) => { action: string; path?: string } | null = () => ({ action: 'refresh' })) => async () => {
        try { chosen = after(await work()) } catch (error) { chosen = { action: 'error', path: error instanceof Error ? error.message : String(error) } }
      }
      const done = (action: string, target = path) => () => { chosen = { action, path: target } }
      const items: Electron.MenuItemConstructorOptions[] = background ? [
        { label: 'New Folder', click: done('new-folder', path) }, { label: 'New File', click: done('new-file', path) },
        { type: 'separator' }, { label: 'Show in Finder', click: () => shell.showItemInFolder(full) },
        { label: 'Copy Path', click: () => clipboard.writeText(full) },
      ] : [
        { label: 'Open', click: done('open') },
        { label: 'Open With Default App', click: act(async () => { const error = await shell.openPath(full); if (error) throw new Error(error) }, () => null) },
        { type: 'separator' },
        { label: 'Move to Trash', click: act(() => shell.trashItem(full)) },
        { type: 'separator' },
        { label: 'Get Info', click: () => execFile('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to activate', '-e', 'tell application "Finder" to open information window of (POSIX file (item 1 of argv) as alias)', '-e', 'end run', full]) },
        { label: 'Rename…', click: done('rename') },
        { label: `Compress “${name}”`, click: act(() => projectFiles.compress(path)) },
        { label: 'Duplicate', click: act(() => projectFiles.duplicate(path)) },
        { label: 'Quick Look', enabled: !directory, click: () => owner?.previewFile(full) },
        { type: 'separator' },
        { label: `Copy “${name}”`, click: () => execFile('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'set the clipboard to (POSIX file (item 1 of argv))', '-e', 'end run', full]) },  // pastes as the file in Finder, Mail…
        { label: 'Copy Path', click: () => clipboard.writeText(full) },
        { role: 'shareMenu', sharingItem: { filePaths: [full] } },
        { type: 'separator' },
        { label: 'Show in Finder', click: () => shell.showItemInFolder(full) },
        { label: 'New Folder', click: done('new-folder', folder) }, { label: 'New File', click: done('new-file', folder) },
      ]
      // A click runs before the menu reports closing; the async ones finish right after, so wait for them a moment.
      Menu.buildFromTemplate(items).popup({ window: owner ?? undefined, callback: () => setTimeout(() => resolve(chosen), 50) })
    })
  })
  appIpc.handle('project:rename', (_event, path: string, to: string) => projectFiles.renameEntry(path, to))
  appIpc.handle('project:create', (_event, folder: string, name: string, directory: boolean) => projectFiles.create(folder, name, directory))
  // The folder the Files pane shows, opened in Finder.
  appIpc.handle('project:openFolder', async (_event, path: string) => { const error = await shell.openPath(await projectFiles.resolved(typeof path === 'string' ? path : '')); if (error) throw new Error(error) })
  // Show in Finder; returns the file's full path (Copy path uses it).
  appIpc.handle('project:reveal', async (_event, path: string) => { const full = await projectFiles.resolved(path); shell.showItemInFolder(full); return full })
  appIpc.handle('project:openExternal', async (_event, path: string) => { const error = await shell.openPath(await projectFiles.resolved(path)); if (error) throw new Error(error) })
  appIpc.handle('app:version', () => app.getVersion())
  appIpc.handle('memory:report', () => memoryReport())
  appIpc.handle('memory:wake', (_e, id: unknown) => typeof id === 'string' && !stoppedByYou.has(id) ? resumeLater(id) : false)
  appIpc.handle('memory:detail', () => memoryDetail())
  appIpc.handle('memory:process', (_e, pid: unknown) => processInfo(Number(pid)))
  appIpc.handle('memory:stop', (_e, pid: unknown, force: unknown) => Number.isInteger(pid) && Number(pid) > 1 ? stopProcess(Number(pid), force === true) : 'Not a process.')
  appIpc.handle('memory:storage', () => storageReport())
  // Feedback: an email to Maracuya Labs in the person's own mail app, with the version and Mac already filled in.
  // macOS keeps Downloads, Documents and Desktop behind a permission; this opens the page where TerminAI is allowed in.
  appIpc.handle('app:full-disk-access', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'))
  appIpc.handle('app:privacy-files', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'))
  // Feedback goes to TerminAI's server (we read it there); if the server cannot be reached, an email in Mail instead.
  appIpc.handle('app:feedback', async (_e, text: unknown, email: unknown) => {
    const body = `${typeof text === 'string' ? text.slice(0, 4000) : ''}\n\n—\nTerminAI ${app.getVersion()} · macOS ${process.getSystemVersion()} · ${process.arch}`
    const sent = await fetch(`${DEFAULT_WORKSPACE_URL}/api/feedback`, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', 'X-TerminAI-Version': app.getVersion() },
      body: JSON.stringify({ message: body, email: typeof email === 'string' ? email : undefined }) }).then(r => r.ok).catch(() => false)
    if (sent) return 'sent'
    await shell.openExternal(`mailto:info@maracuyalabs.com?subject=${encodeURIComponent(`TerminAI feedback (${app.getVersion()})`)}&body=${encodeURIComponent(body)}`)
    return 'mail'
  })
  // macOS says memory is tight: name the tabs using most, before something is killed. A click opens Settings › Memory.
  watchMemory(r => {
    if (!Notification.isSupported()) return
    const tabName = (id: string) => { const t = store.load().tabs.find(x => x.ptyId === id); return t?.customTitle || t?.name || t?.title || basename(ptys.cwdOf(id)) || 'Session' }
    const top = r.tabs.slice(0, 3).map(t => `${tabName(t.id)} ${(t.mb / 1024).toFixed(1)} GB`).join(', ')
    notice('memory', r.pressure === 'critical' ? 'Your Mac is out of memory' : 'Memory is getting tight', `Using most: ${top}.`, { open: 'memory' })
    const note = new Notification({ title: r.pressure === 'critical' ? 'Your Mac is out of memory' : 'Memory is getting tight', body: `Close a few sessions before apps get closed. Using most: ${top}.`, silent: true })
    note.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.focus(); win.webContents.send('settings:open', 'memory') })
    note.show()
  })
  watchFullscreenOff()
  // TerminAI's own caches stay small: see housekeeping.ts.
  watchHousekeeping()
  // MacGuard paused a chat to keep the Mac from freezing: the tab says so, with Resume, and the bell has it (a click opens the tab).
  appIpc.handle('macguard:state', () => guardState())
  appIpc.handle('macguard:details', async () => { const d = await guardDetails(); return d && { ...d, sessions: ptys.liveIds().filter(id => ptys.agentOf(id).alive).length } })
  appIpc.handle('macguard:restart', () => restartGuard())
  appIpc.handle('macguard:pause', async (_e, minutes: unknown) => { await pauseGuard(typeof minutes === 'number' && minutes > 0 ? Math.min(minutes, 7 * 24 * 60) : null); const s = await guardState(); win?.webContents.send('macguard:state', s); return s })
  appIpc.handle('macguard:unpause', async () => { await unpauseGuard(); const s = await guardState(); win?.webContents.send('macguard:state', s); return s })
  appIpc.handle('macguard:resume', async (_e, ids: unknown) => { await resumeGuard(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []); return guardState() })
  watchGuard(s => { guardPaused = new Set((s?.paused ?? []).map(p => p.id)); if (win && !win.isDestroyed()) win.webContents.send('macguard:state', s) }, p => {
    const t = store.load().tabs.find(x => x.ptyId === p.id), name = t?.customTitle || t?.name || t?.title || p.name || 'Session'
    notice('memory', `Paused by MacGuard: ${name}`, `At ${p.at.slice(0, 5)} the Mac was about to run out of memory. Open the tab and press Resume, or it resumes by itself once the Mac is back to normal.`, { tab: p.id })
  })
  appIpc.handle('app:check-updates', () => checkForUpdatesNow(win, true))
  appIpc.handle('chromium:import', async (_e, from?: string) => { if (!chromium) throw new Error('Not ready yet'); return chromium.importChrome(typeof from === 'string' ? from : undefined) })
  appIpc.handle('chromium:chromeProfiles', () => chromium ? chromium.chromeProfiles() : [])
  appIpc.handle('app:update-ready', () => (process.env.TERMINAI_TEST_BUILD && process.env.TERMINAI_FAKE_UPDATE) || updateReady() || '')
  appIpc.handle('app:install-update', () => installUpdateNow())
  appIpc.handle('window:fullscreen', () => win?.isFullScreen() || false)
  appIpc.handle('window:toggle-maximize', () => {
    if (!win) return
    if (win.isMaximized()) win.unmaximize(); else win.maximize()
  })
  appIpc.handle('browser:state', () => browser?.state())
  appIpc.handle('browser:action', (_event, type: string, input) => browser?.action(type, input))
  appIpc.handle('browser:navigate', (_event, url: unknown) => browser?.navigate(url))
  appIpc.handle('browser:command', (_event, command: string) => browser?.command(command))
  appIpc.handle('browser:layout', (_event, bounds) => browser?.layout(bounds))
  appIpc.handle('chromium:status', () => chromium?.current())
  appIpc.handle('chromium:pages', () => chromium?.pages() ?? [])
  appIpc.handle('chromium:showPage', (_event, id: unknown) => chromium?.showPage(id))
  appIpc.handle('chromium:closePage', (_event, id: unknown) => chromium?.closePage(id))
  appIpc.handle('chromium:open', (_event, url: unknown) => chromium?.open(typeof url === 'string' && url ? url : undefined))
  // TerminAI Browser inside the browser pane: where the pane is, and Pop out / back in.
  appIpc.handle('chromium:pane', (_event, r: unknown) => {
    const v = r as { x?: unknown; y?: unknown; width?: unknown; height?: unknown; visible?: unknown } | null
    chromium?.setPane(v && [v.x, v.y, v.width, v.height].every(n => typeof n === 'number' && isFinite(n as number)) ? { x: v.x as number, y: v.y as number, width: v.width as number, height: v.height as number, visible: v.visible === true } : null)
  })
  appIpc.handle('chromium:inPane', (_event, on: unknown) => chromium?.setInPane(on === true))
  // ---- terminal ----------------------------------------------------------
  appIpc.handle('pty:create', (_e, opts: { cwd?: string; cols?: number; rows?: number; browserKey?: string }) => {
    const created = ptys.createSession(opts ?? {})
    // Settings › General › Trust folders automatically (on by default): Claude Code does not stop at "do you trust this folder".
    if (store.load().autoTrust) trustFolder(created.cwd)
    return created
  })
  appIpc.on('pty:close', (_event, { id }: {id: string}) => { forgetTab(id); ptys.closeSession(id) })
  // Right-click on a chat in the sidebar: Pause or Resume it, rename, hide or close it. Returns the action picked.
  const sendPaused = () => { if (win && !win.isDestroyed()) win.webContents.send('tab:paused', pausedTabs()) }
  appIpc.handle('tab:pause', async (_e, id: unknown, on: unknown) => { if (typeof id !== 'string') return pausedTabs(); await (on === false ? resumeTab(id) : pauseTab(id)); sendPaused(); return pausedTabs() })
  appIpc.handle('tab:paused', () => pausedTabs())
  appIpc.handle('tab:stop', async (_e, id: unknown) => {
    if (typeof id !== 'string') return false
    if (ptys.statusOf(id) === 'working' && win && !win.isDestroyed()) {
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['Stop', 'Cancel'], defaultId: 1, cancelId: 1, message: 'This conversation is working right now', detail: 'Stop ends its current turn and frees its memory. Resume brings the conversation back where it was.' })
      if (response !== 0) return false
    }
    const ok = await stopTab(id); sendPaused(); return ok
  })
  appIpc.handle('tab:resume', (_e, id: unknown) => { if (typeof id !== 'string') return false; stoppedByYou.delete(id); return resumeLater(id) })
  watchCloud((tabId, cloud) => { if (win && !win.isDestroyed()) win.webContents.send('tab:cloud', { tabId, cloud }) })
  // A cloud tab's actions: open it on claude.ai, put a follow-up command ready in the tab, or bring it to this Mac.
  appIpc.handle('tab:cloud-action', (_e, tabId: unknown, action: unknown, sessionId: unknown) => {
    if (typeof tabId !== 'string' || typeof sessionId !== 'string' || !/^session_[A-Za-z0-9]+$/.test(sessionId)) return false
    if (action === 'open') { void shell.openExternal(`https://claude.ai/code/${sessionId}`); return true }
    if (action === 'message') { const line = `claude -p '' --cloud ${sessionId}`; ptys.write(tabId, line + '\x1b[D'.repeat(line.length - "claude -p '".length)); return true }
    if (action === 'teleport') { ptys.write(tabId, `claude --teleport ${sessionId}\r`); return true }
    return false
  })
  appIpc.handle('tab:menu', (_e, id: unknown, hidden: unknown, cloud: unknown) => new Promise<string | null>(resolve => {
    if (typeof id !== 'string' || !win) return resolve(null)
    const isPaused = !!pausedTabs()[id], running = ptys.agentOf(id).alive
    let picked: string | null = null
    const menu = Menu.buildFromTemplate([
      ...(cloud === true ? [
        { label: 'Open the cloud session on claude.ai', click: () => { picked = 'cloud-open' } },
        { label: 'Send it a message…', toolTip: 'Puts the command in this tab: type your message between the quotes and press Enter', click: () => { picked = 'cloud-message' } },
        { label: 'Bring it to this Mac (teleport)', click: () => { picked = 'cloud-teleport' } },
        { type: 'separator' as const },
      ] : []),
      isPaused ? { label: 'Resume', click: () => { picked = 'resume' } } : { label: 'Pause', enabled: running, toolTip: 'Stops everything running in this chat until you resume it', click: () => { picked = 'pause' } },
      laterResume.has(id) ? { label: 'Resume conversation', click: () => { picked = 'wake' } } : { label: 'Stop (free its memory)', enabled: running, toolTip: 'Claude Code or Codex exits and gives its memory back; Resume brings the same conversation back', click: () => { picked = 'stop' } },
      { type: 'separator' },
      { label: 'Rename…', click: () => { picked = 'rename' } },
      // Share with…: this one conversation with one person. Off the record wins: an Off tab is never shared.
      tabMode(ptys.workspaceKeyOf(id), ptys.cwdOf(id)) === 'off'
        ? { label: 'Share with… (Off the record)', enabled: false }
        : { label: store.load().tabs.find(t => t.ptyId === id)?.share?.people.length ? 'Shared with… (change or stop)' : 'Share with…', click: () => { picked = 'share' } },
      { label: 'Opens by itself', submenu: (() => {
        const p = store.load(), own = p.tabs.find(t => t.ptyId === id)
        const files = own?.autoFiles ?? p.autoShowFiles, browser = own?.autoBrowser ?? p.autoShowBrowser
        return [
          { label: 'Files it shows', type: 'checkbox' as const, checked: files, click: () => { picked = `auto:files:${!files}` } },
          { label: 'TerminAI Browser', type: 'checkbox' as const, checked: browser, click: () => { picked = `auto:browser:${!browser}` } },
        ]
      })() },
      { label: 'Colour', submenu: [
        { label: 'None', click: () => { picked = 'color:' } }, { type: 'separator' as const },
        ...['Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Purple', 'Pink'].map(c => ({ label: c, click: () => { picked = `color:${c.toLowerCase()}` } })),
      ] },
      { label: hidden === true ? 'Unhide' : 'Hide from the sidebar', click: () => { picked = 'hide' } },
      { type: 'separator' },
      { label: 'Close', click: () => { picked = 'close' } },
    ])
    menu.popup({ window: win, callback: () => setTimeout(() => resolve(picked), 0) })
  }))
  appIpc.handle('pty:unclose', (_event, { id }: {id: string}) => ptys.uncloseSession(id))
  appIpc.handle('pty:agent', (_event, { id }: {id: string}) => ptys.agentOf(id))
  appIpc.handle('pty:resumeCommand', (_event, desc) => ptys.resumeCommandFor(desc || {}))
  let nextResume = 0
  appIpc.on('pty:exec', (_event, { id, cmd, resume }: {id: string; cmd: string; resume?: { continue?: boolean; later?: boolean }}) => {
    const line = String(cmd || '')
    // After a restart only the open tab and the ones that were working start at once; forty Claude Codes starting
    // together leave every tab blank for a long time. The others resume when they are opened (memory:wake).
    if (resume?.later && line) {
      laterResume.set(id, { line, carryOn: resume.continue === true })
      ptys.execWhenReady(id, `clear; printf '\\n  \\033[2mThis conversation resumes when you open the tab.\\033[0m\\n\\n'`)
      return
    }
    // Restored conversations start one every 1.5 s, so twenty Claude Codes never start at the same moment.
    if (resume && line) {
      const at = Math.max(Date.now(), nextResume); nextResume = at + 3000
      setTimeout(() => startAgent(id, line, { carryOn: resume.continue === true }), at - Date.now())
      return
    }
    startAgent(id, line, resume ? { carryOn: resume.continue === true } : undefined)
  })
  appIpc.handle('pty:size', (_event, { id }: {id: string}) => ptys.sizeOf(id))
  appIpc.on('tab:reply', (_event, reply) => controlReply(reply))
  appIpc.handle('clip:image', async (_event, path: string) => {
    if (typeof path !== 'string') return false
    const image = nativeImage.createFromPath(path)
    if (image.isEmpty()) return false
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })]); return true
  })
  appIpc.handle('app:launch', () => ({ crashed: crashedLastRun }))
  appIpc.handle('pty:list', () => ptys.list())
  appIpc.handle('pty:attach', (e, { id }: { id: string }) => ptys.attach(e.sender, id))
  appIpc.on('pty:write', (_e, { id, data }: { id: string; data: string }) => ptys.write(id, data))
  // Clean view: the tab's conversation without tool calls, and a message typed into it from the view's box.
  appIpc.handle('clean:read', (_e, { id, seen }: { id: string; seen?: number }) => typeof id === 'string' && ptys.liveIds().includes(id) ? readClean(id, transcriptOf, typeof seen === 'number' ? seen : -1) : { file: false, version: 0, items: [] })
  // A picture pasted into the Clean view's box (it has no file): saved so its path can go in, as a drag would.
  appIpc.handle('clean:saveImage', (_e, { data, type }: { data: ArrayBuffer; type: string }) => {
    if (!(data instanceof ArrayBuffer) || data.byteLength > 30_000_000) return ''
    const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/gif' ? 'gif' : type === 'image/webp' ? 'webp' : 'png'
    const dir = join(tmpdir(), 'terminai-pasted'); mkdirSync(dir, { recursive: true })
    const file = join(dir, `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`)
    writeFileSync(file, Buffer.from(data)); return file
  })
  // A small preview of an attached picture for its chip (a data URL; pictures up to 15 MB).
  appIpc.handle('clean:thumb', async (_e, { path }: { path: string }) => {
    if (typeof path !== 'string' || !/\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(path)) return ''
    try { const img = nativeImage.createFromPath(path); if (img.isEmpty()) return ''; return img.resize({ height: 64 }).toDataURL() } catch { return '' }
  })
  appIpc.handle('clean:send', (_e, { id, text }: { id: string; text: string }) => typeof id === 'string' && typeof text === 'string' && text.length < 100_000 && ptys.liveIds().includes(id) ? sendClean(id, text) : undefined)
  appIpc.on('pty:resize', (_e, { id, cols, rows }: { id: string; cols: number; rows: number }) =>
    ptys.resize(id, cols, rows),
  )
  appIpc.on('pty:kill', (_e, { id }: { id: string }) => ptys.kill(id))
  appIpc.handle('pty:process', (_e, { id }: { id: string }) => ptys.foregroundProcess(id))
  // Sub-agents still running in the background keep a waiting conversation shown as working (orange).
  appIpc.handle('pty:status', (_e, { id }: { id: string }) => { const s = ptys.statusOf(id); return s === 'waiting' && ptys.agentOf(id).kind === 'claude' && backgroundAgents(transcriptOf(id)) > 0 ? 'working' : s })
  appIpc.on('pty:question', (_e, { id, kind }: { id: string; kind: QuestionKind | null }) => ptys.setQuestion(id, kind))
  appIpc.handle('pty:usedClaude', (_e, { id }: { id: string }) => ptys.usedClaude(id))
  appIpc.handle('pty:cwd', (_e, { id }: { id: string }) => ptys.cwdOf(id))
  appIpc.handle('pty:claudeSession', (_e, { id }: { id: string }) => ptys.claudeSessionOf(id))
  appIpc.handle(
    'pty:recentSessions',
    (_e, { cwd, limit }: { cwd: string; limit: number }) => ptys.recentClaudeSessions(cwd, limit),
  )
  appIpc.handle('pty:canResume', (_e, { sessionId }: { sessionId: string }) =>
    ptys.claudeSessionExists(sessionId),
  )
  appIpc.on('tab:active', (_e, { id }: { id: string | null }) => {
    activeTabId = id
  })

  // ---- to-do -------------------------------------------------------------
  const todosChanged = () => { if (win && !win.isDestroyed()) win.webContents.send('todos:changed') }
  todos = createTodos(app.getPath('userData'), {
    // The test build never falls back to the real shared repo: it syncs only with TERMINAI_TASKS_REMOTE.
    // A member's Mac (tasksKey) never clones: its shared page goes through the server only.
    remote: !store.load().teamTasks || store.load().tasksKey ? '' : process.env.TERMINAI_TASKS_REMOTE || (process.env.TERMINAI_TEST_BUILD ? '' : DEFAULT_TASKS_REMOTE),
    user: () => store.load().tasksUser,
    key: () => store.load().tasksKey,
    serverOnly: () => { const p = store.load(); return p.teamTasks && !!p.tasksKey },
    changed: todosChanged,
    listsChanged: writeGuides,
    // A member's To-do is in the organisation picked in Sync; the partners' in the one their column is in.
    server: { ...workspaceTasks, load: (user: string) => workspaceTasks.load(user, store.load().workspaceId) },
    // The other Mac's edits, pulled by a sync: one notice per sync, a click opens the To-do sheet.
    notify: ({ by, changed, removed, mentioned, requests, answered }) => {
      const name = memberName(by), count = changed.length + removed.length
      // A request from the partner: its own notice, answered from the notice (Accept, or Reply to add a message).
      for (const t of requests ?? []) {
        if (win && !win.isDestroyed()) win.webContents.send('todos:notice', { text: `${name} asks${t.request?.urgent ? ' (urgent)' : ''}: ${t.title}`, mention: true })
        notice('request', `${t.request?.urgent ? 'Urgent request' : 'Request'} from ${name}`, t.title, { open: 'todos' })
        if (!Notification.isSupported()) continue
        const n = new Notification({ title: `${t.request?.urgent ? 'Urgent request' : 'Request'} from ${name}`, body: t.title + (t.notes ? `\n${t.notes.slice(0, 140)}` : ''),
          actions: [{ type: 'button', text: 'Accept' }, { type: 'button', text: 'Decline' }], hasReply: true, replyPlaceholder: 'Accept with a message', closeButtonText: 'Later', silent: true })
        n.on('action', (_e, i) => void todos.answer(t.id, i === 0).catch(() => {}))
        n.on('reply', (_e, reply) => void todos.answer(t.id, true, reply).catch(() => {}))
        n.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.webContents.send('todos:open') })
        n.show()
      }
      for (const t of answered ?? []) {
        if (!Notification.isSupported()) continue
        const ok = t.request?.status === 'accepted'
        notice('request', `${name} ${ok ? 'accepted' : 'declined'} your request`, `${t.title}${t.request?.reply ? ` · “${t.request.reply}”` : ''}`, { open: 'todos' })
        new Notification({ title: `${name} ${ok ? 'accepted' : 'declined'} your request`, body: `${t.title}${t.request?.reply ? `\n“${t.request.reply}”` : ''}`, silent: true }).show()
      }
      if ((requests?.length || answered?.length) && count === (requests?.length ?? 0) + (answered?.length ?? 0)) return
      const ai = changed.length > 0 && changed.every(task => task.updatedVia === 'ai') ? `${name}’s AI` : name
      const body = mentioned?.length ? `${ai} tagged you in “${mentioned[0].title}”${mentioned.length > 1 ? ` and ${mentioned.length - 1} more` : ''}`
        : changed.length === 1 && !removed.length ? `${ai} changed “${changed[0].title}”` : removed.length === 1 && !changed.length ? `${name} deleted “${removed[0]}”` : `${ai} changed ${count} shared tasks`
      // Inside TerminAI too, top right: the system notice is easy to miss while working in a tab.
      if (win && !win.isDestroyed()) win.webContents.send('todos:notice', { text: body, mention: !!mentioned?.length })
      notice('todo', 'To-do', body, { open: 'activity' })
      if (!Notification.isSupported()) return
      const note = new Notification({ title: 'To-do', body, silent: true })
      note.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.webContents.send('todos:open') })
      note.show()
    },
  })
  const scopeOf = (scope: unknown): TaskScope => {
    if (scope !== 'personal' && scope !== 'shared') throw new Error('Invalid task list')
    return scope
  }
  appIpc.handle('todos:list', () => todos.list())
  appIpc.handle('todos:save', (_e, scope: unknown, input: TaskInput) => todos.save(scopeOf(scope), input && typeof input === 'object' ? input : {}))
  appIpc.handle('todos:saveMany', (_e, scope: unknown, inputs: unknown) => todos.saveMany(scopeOf(scope), Array.isArray(inputs) ? inputs.map(input => input && typeof input === 'object' ? input : {}) : []))
  appIpc.handle('todos:remove', (_e, scope: unknown, id: string) => todos.remove(scopeOf(scope), id))
  appIpc.handle('todos:removeMany', (_e, scope: unknown, ids: unknown) => todos.removeMany(scopeOf(scope), Array.isArray(ids) ? ids : []))
  appIpc.handle('todos:restore', (_e, scope: unknown, tasks: unknown) => todos.restore(scopeOf(scope), Array.isArray(tasks) ? tasks : []))
  appIpc.handle('todos:move', (_e, from: unknown, id: string, assignee?: Task['assignee'], order?: number, into?: string) => todos.move(scopeOf(from), id, assignee, order, into))
  appIpc.handle('todos:addList', (_e, name: unknown) => todos.addList(name))
  appIpc.handle('todos:renameList', (_e, id: unknown, name: unknown) => todos.renameList(id, name))
  appIpc.handle('todos:removeList', (_e, id: unknown) => todos.removeList(id))
  appIpc.handle('todos:restoreList', (_e, id: unknown) => todos.restoreList(id))
  appIpc.handle('todos:describeList', (_e, id: unknown, about: unknown) => todos.describeList(id, about))
  appIpc.handle('todos:sync', () => todos.sync())
  appIpc.handle('todos:answer', async (_e, id: unknown, accept: unknown, reply: unknown) => { await todos.answer(id, accept === true, reply); return todos.list() })
  appIpc.handle('todos:request', async (_e, title: unknown, note: unknown, urgent: unknown) => { await todos.request(title, note, urgent === true); return todos.list() })
  appIpc.handle('todos:markSeen', (_e, ids: unknown) => todos.markSeen(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []))
  appIpc.handle('todos:history', (_e, id: unknown) => todos.history(String(id)))
  appIpc.handle('todos:activity', () => todos.activity())
  // Pictures for a task's note, small enough for the repo: at most 2000 px a side, PNG while that stays
  // under 1.5 MB (a screenshot keeps its text sharp), else JPEG.
  async function todoImage(bytes: Buffer): Promise<[Buffer, 'png' | 'jpg']> {
    let image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) {
      // HEIC and the like: macOS's sips turns them into a JPEG first.
      const tmp = join(app.getPath('temp'), `terminai-image-${process.pid}-${Date.now()}`)
      try { writeFileSync(tmp, bytes); await execFileAsync('/usr/bin/sips', ['-s', 'format', 'jpeg', tmp, '--out', `${tmp}.jpg`], { timeout: 30_000 }); image = nativeImage.createFromPath(`${tmp}.jpg`) }
      catch {} finally { rmSync(tmp, { force: true }); rmSync(`${tmp}.jpg`, { force: true }) }
    }
    if (image.isEmpty()) throw Error('That file is not an image.')
    const { width, height } = image.getSize()
    if (Math.max(width, height) > 2000) image = image.resize(width >= height ? { width: 2000, quality: 'best' } : { height: 2000, quality: 'best' })
    const png = image.toPNG()
    return png.length <= 1.5 * 1024 * 1024 ? [png, 'png'] : [image.toJPEG(85), 'jpg']
  }
  appIpc.handle('todos:addImage', async (_e, scope: unknown, id: unknown, bytes: unknown) => {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 40 * 1024 * 1024) throw Error('That image is too large.')
    return todos.addImage(scopeOf(scope), String(id), ...await todoImage(Buffer.from(bytes)))
  })
  appIpc.handle('todos:pickImages', async (_e, scope: unknown, id: unknown) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win!, { title: 'Add images to the task', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'heic', 'heif', 'gif', 'webp', 'tiff', 'tif', 'bmp'] }] })
    let list = todos.list()
    if (!canceled) for (const path of filePaths) list = await todos.addImage(scopeOf(scope), String(id), ...await todoImage(await readFile(path)))
    return list
  })
  appIpc.handle('todos:removeImage', (_e, scope: unknown, id: unknown, name: unknown) => todos.removeImage(scopeOf(scope), String(id), String(name)))
  appIpc.handle('todos:imageThumb', (_e, scope: unknown, id: unknown, name: unknown) => {
    const file = todos.imagePath(scopeOf(scope), String(id), String(name)), image = file ? nativeImage.createFromPath(file) : null
    if (!image || image.isEmpty()) return ''
    return (image.getSize().height > 240 ? image.resize({ height: 240, quality: 'good' }) : image).toDataURL()
  })
  appIpc.handle('todos:imageFull', (_e, scope: unknown, id: unknown, name: unknown) => {
    const file = todos.imagePath(scopeOf(scope), String(id), String(name)), image = file ? nativeImage.createFromPath(file) : null
    return !image || image.isEmpty() ? '' : image.toDataURL()
  })
  // Or in the Files pane, the way `terminai show` opens a file.
  appIpc.handle('todos:showImage', (_e, scope: unknown, id: unknown, name: unknown) => {
    const file = todos.imagePath(scopeOf(scope), String(id), String(name))
    if (!file) throw Error('That image has not arrived on this Mac yet.')
    queueOpenFile(file)
  })
  // Pull on open and every 3 minutes, quietly; pushes happen on every change.
  void syncTodos()
  // ---- the bridge: tabs as shared conversations, agents messaging each other's sessions
  const tabName = (id: string) => { const tab = store.load().tabs.find(t => t.ptyId === id); return tab?.customTitle || tab?.name || tab?.title || basename(ptys.cwdOf(id)) || 'Session' }
  bridge = createBridge({
    paused: id => !!pausedTabs()[id] || guardPaused.has(id),
    // A test build has no team, unless a test hands it a local server (tests/requests-session-ui.cjs).
    team: async () => !process.env.TERMINAI_TEST_BUILD ? teamOf(teamKey(), store.load().workspaceId) : testTeam(),
    tabName,
    // Share with…: saved with the tab (like its colour), from the sidebar's picker.
    shareOf: (tabId: string) => store.load().tabs.find(t => t.ptyId === tabId)?.share ?? null,
    wake: (tabId: string) => resumeLater(tabId),
    side: (tabId: string, from: string) => sideTab(tabId, `↪ ${from} · ${tabName(tabId)}`),
    waiting: (tabId: string) => laterResume.has(tabId),
    requests: requestsTab,
    toRequests: () => store.load().agentMessages === 'requests',
    isRequests: isRequestsTab,
    asking: tabId => asksPending(tabId) > 0,
    approve: async (from, tab, text, tabId, force, requests) => {
      // A bot set to ask every time (or asking something risky) asks even when messages are set to Allow.
      if (store.load().agentMessages === 'allow' && !force) return true
      if (!requests && store.load().agentMessages === 'side' && !force && ptys.agentOf(tabId).kind) return 'side'
      // No window to ask in (closed, with the app still running): the message waits; nothing gets in unasked.
      if (!win || win.isDestroyed()) return null
      // No switch to the tab being messaged: the dialog names it, and the tab you are typing in stays in view.
      // "In a side conversation": a new conversation answers it and asks this one when it must (queued until it is free).
      // Into a requests session (asked only for something risky): it is already a conversation of its own.
      const canFork = !requests && !!ptys.agentOf(tabId).kind
      const buttons = [...(canFork ? ['In a side conversation'] : []), 'Allow here', 'Decline', ...(force ? [] : ['Always allow'])]
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons, defaultId: buttons.indexOf('Decline'), cancelId: buttons.indexOf('Decline'),
        message: `${from} wants to message “${tab}”`, detail: (text.length > 2000 ? `${text.slice(0, 2000)}\n… (${text.length - 2000} more characters not shown: Decline if you cannot see what it asks)` : text) + (force ? '\n\nThis bot is set to ask before its messages reach your sessions.' : '') + (canFork ? '\n\nIn a side conversation: a new conversation in its own tab takes the request. When it needs something from this one, it asks, and the question waits until this one has finished its turn, so this conversation is never interrupted.' : '') })
      const picked = buttons[response]
      if (picked === 'Always allow') store.save({ ...store.load(), agentMessages: 'allow' })
      if (picked === 'In a side conversation') return 'side'
      return picked !== 'Decline'
    },
    notify: (title, body, tabId) => {
      notice('agent', title, body, { tab: tabId })
      if (!Notification.isSupported()) return
      const note = new Notification({ title, body, silent: true })
      note.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.focus(); win.webContents.send('tab:request', { reqId: `notice-${Date.now()}`, kind: 'focus', input: { id: tabId } }) })
      note.show()
      // The tab gets the partner's outline in the sidebar until it is opened.
      const from = /^(?:Reply from )?(.+?)'s agent/.exec(title)?.[1]
      if (from && win && !win.isDestroyed()) win.webContents.send('team:incoming', { tabId, from })
    },
  })
  bridge.start()
  appIpc.handle('team:agentMessages', (_e, v: unknown) => { if (v === 'requests' || v === 'ask' || v === 'allow' || v === 'side') store.save({ ...store.load(), agentMessages: v }); return store.load().agentMessages })
  // Where requests sessions start: a folder picked here, or '' for the home folder.
  appIpc.handle('team:requestsFolder', async (_e, pick: unknown) => {
    if (pick === true) {
      const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath: store.load().requestsFolder || homedir(), message: 'Choose the folder requests sessions start in' })
      if (!r.canceled && r.filePaths[0]) store.save({ requestsFolder: r.filePaths[0] })
    } else if (pick === null) store.save({ requestsFolder: '' })
    return store.load().requestsFolder
  })
  appIpc.handle('team:tabs', () => { const p = store.load(); return { agentMessages: p.agentMessages, requestsFolder: p.requestsFolder, byDefault: p.shareConversations, tabs: ptys.liveIds().filter(id => ptys.agentOf(id).kind).map(id => { const key = ptys.workspaceKeyOf(id); return { key, name: tabName(id), shared: tabMode(key, ptys.cwdOf(id)) === 'shared', mode: tabMode(key, ptys.cwdOf(id)), own: !!p.tabModes[key] || p.tabSharing[key] !== undefined, rule: defaultMode(ptys.cwdOf(id)) } }), folders: p.folderSharing } })
  appIpc.handle('team:folder', async (_e, folder: unknown, mode: unknown) => {
    const p = store.load(), rules = { ...p.folderSharing }
    let path = typeof folder === 'string' ? folder : ''
    if (folder === null || folder === 'git:') {
      const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], defaultPath: homedir(), message: folder ? 'Choose a folder of the git repo: the rule covers every clone and worktree of it' : 'Choose a folder to set what Matteo may see of its conversations' })
      if (r.canceled || !r.filePaths[0]) return p.folderSharing
      path = r.filePaths[0]
      if (folder === 'git:') { const repo = repoOf(path); if (!repo) throw new Error('That folder is not in a git repo with a remote.'); path = `git:${repo}` }
    }
    if (!path || path.length > 1000) throw new Error('Invalid folder')
    if (mode === null) delete rules[path]; else if (mode === 'shared' || mode === 'private' || mode === 'off') rules[path] = mode; else throw new Error('Invalid mode')
    store.save({ ...p, folderSharing: rules }); void bridge?.tick(); return rules
  })
  // The privacy selector beside a tab's account: Shared, Only me or Off the record for that tab alone; null follows the folder rules again.
  appIpc.handle('team:tabMode', (_e, key: unknown, mode: unknown) => {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(key) || !(mode === null || mode === 'shared' || mode === 'private' || mode === 'off')) throw new Error('Invalid')
    const p = store.load(), { [key]: _m, ...modes } = p.tabModes, { [key]: _s, ...sharing } = p.tabSharing
    store.save({ ...p, tabModes: mode ? { ...modes, [key]: mode } : modes, tabSharing: sharing })
    void bridge?.tick()
  })
  appIpc.handle('team:share', (_e, key: unknown, shared: unknown) => {
    if (typeof shared !== 'boolean') throw new Error('Invalid')
    const p = store.load()
    if (key === null) store.save({ ...p, shareConversations: shared })
    else if (typeof key === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(key)) { const { [key]: _, ...modes } = p.tabModes; store.save({ ...p, tabSharing: { ...p.tabSharing, [key]: shared }, tabModes: modes }) }
    else throw new Error('Invalid')
    void bridge?.tick()
  })
  // ---- work log: this person's day, sent to the workspace every 10 minutes (yesterday once, it may run past midnight)
  const logDay = async (day: string) => {
    const user = store.load().tasksUser
    if (!user || process.env.TERMINAI_TEST_BUILD) return
    const p = store.load()
    await workspaceWorklog.put(teamKey(), day, await workDay(day, user, p.worklogSkip, modeOfConversation)).catch(err => console.warn('[worklog]', err?.message ?? err))
  }
  setTimeout(() => { void logDay(today(new Date(Date.now() - 86400_000))).then(() => logDay(today())) }, 20_000)
  setInterval(() => void logDay(today()), 10 * 60_000)
  // ---- comments on shared notes: a comment on your note, a reply in your thread or an @mention of you reaches the bell.
  // Every minute, the notes' activity since the last look; the first look only marks where it starts (nothing old rings).
  let notesSeen = ''
  const noteComments = async () => {
    if (process.env.TERMINAI_TEST_BUILD) return
    const team = await teamOf(teamKey(), store.load().workspaceId).catch(() => null); if (!team) return
    const { activity = [] } = await team.call(`/api/companies/${team.id}/notes/activity?limit=50${notesSeen ? `&after=${notesSeen}` : ''}`)
    const first = !notesSeen
    if (activity[0]?.id) notesSeen = activity[0].id; else if (first) notesSeen = '0'
    if (first) return
    for (const a of [...activity].reverse()) {
      if (a.action !== 'commented' || !a.forMe) continue
      const who = String(a.byName || 'Someone').split(' ')[0], title = `${who} ${a.detail?.reply ? 'replied' : 'commented'} on “${String(a.noteTitle || 'a note').slice(0, 80)}”`
      notice('todo', title, String(a.detail?.excerpt ?? ''), { open: 'todos' })
      if (win && !win.isDestroyed()) win.webContents.send('todos:notice', { text: `${title}: ${a.detail?.excerpt ?? ''}`, mention: true })
      if (!Notification.isSupported()) continue
      const n = new Notification({ title, body: String(a.detail?.excerpt ?? ''), silent: true })
      n.on('click', () => { if (!win || win.isDestroyed()) return; win.show(); win.webContents.send('todos:open') })
      n.show()
    }
  }
  setTimeout(() => void noteComments().catch(() => {}), 30_000)
  setInterval(() => void noteComments().catch(err => console.warn('[notes]', err?.message ?? err)), 60_000)
  appIpc.handle('worklog:get', async (_e, day: unknown) => {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Invalid day')
    const user = store.load().tasksUser, mine = user ? await workDay(day, user, store.load().worklogSkip) : null
    // Your own day is read here, always current; the partner's comes from the workspace.
    const shared = user ? await workspaceWorklog.get(teamKey(), day).catch(() => null) : null
    // Your own key in the workspace: the partners' column (ilai, livio), or 'u:<id>' for every other member.
    const p = store.load(), me = (p.teamTasks && !p.tasksKey ? user : shared?.me || p.tasksKey) || user
    return { day, me, names: shared?.names ?? {}, people: { ...(shared?.people ?? {}), ...(mine && me ? { [me]: mine } : {}) }, offline: shared === null }
  })
  // Which conversations are running, written down every 30 s (not only at quit): whatever ends TerminAI (an update
  // installed at night, a crash, a force quit) the next launch starts those again.
  setInterval(() => {
    if (quitting) return
    const prefs = store.load(); let changed = false
    const tabs = prefs.tabs.map(tab => { if (!tab.ptyId) return tab
      const a = ptys.agentOf(tab.ptyId), alive = !!a.kind && a.alive, open = tab.ptyId === activeTabId
      if (!!tab.wasAlive === alive && !!tab.open === open) return tab
      changed = true; return { ...tab, wasAlive: alive, open } })
    if (changed) store.save({ tabs })
  }, 30_000)
  setInterval(() => void syncTodos(), 60_000)   // a minute: edits from the phone, the web and the members come in through here

  // ---- Claude accounts ---------------------------------------------------
  const accounts = createAccounts(app.getPath('userData'), {
    changed: () => { if (win && !win.isDestroyed()) win.webContents.send('accounts:changed') },
    flowChanged: (flow) => { if (win && !win.isDestroyed()) win.webContents.send('accounts:flow', flow) },
  })
  appIpc.handle('accounts:list', () => accounts.listing())
  appIpc.handle('accounts:forTab', (_e, ptyId: unknown) => accounts.forTab(String(ptyId)))
  appIpc.handle('accounts:use', (_e, ptyId: unknown, id: unknown) => accounts.use(String(ptyId), String(id)))
  appIpc.handle('accounts:mode', (_e, mode: unknown) => accounts.setMode(mode))
  appIpc.handle('accounts:default', (_e, id: unknown) => accounts.setDefault(String(id)))
  appIpc.handle('accounts:add', (_e, label: unknown) => accounts.add(label))
  appIpc.handle('accounts:open', (_e, flowId: unknown, profileDir: unknown) => accounts.openInChrome(String(flowId), String(profileDir)))
  appIpc.handle('accounts:cancel', (_e, flowId: unknown) => accounts.cancel(String(flowId)))
  appIpc.handle('accounts:remove', (_e, id: unknown) => accounts.remove(String(id)))
  appIpc.handle('accounts:rename', (_e, id: unknown, label: unknown) => accounts.rename(String(id), label))
  appIpc.handle('accounts:chromeProfiles', () => chromeProfiles())
  appIpc.handle('accounts:refreshUsage', () => accounts.refreshUsage())

  // ---- prefs -------------------------------------------------------------
  appIpc.handle('prefs:get', () => store.load())
  appIpc.handle('prefs:set', (_e, patch: Partial<Prefs>) => {
    // Once quitting has begun the tabs are final (before-quit saved them): the window's last polls see shells going away.
    if (quitting && patch.tabs) { const { tabs: _late, ...rest } = patch; patch = rest }
    // The window's tab list does not know which conversations run: keep what the main process noted (wasAlive, open).
    if (patch.tabs) { const before = new Map(store.load().tabs.map(t => [t.ptyId, t])); patch = { ...patch, tabs: patch.tabs.map(t => { const b = t.ptyId ? before.get(t.ptyId) : undefined; return b && t.wasAlive === undefined ? { ...t, wasAlive: b.wasAlive, open: b.open } : t }) } }
    const next = store.save(patch)
    // The first clone waits for the user to say who they are in the To-do sheet.
    // Private tasks are per user: the sheet reloads them once the new name is saved.
    if (patch.tasksUser) { todosChanged(); void todos.sync(); writeGuides() }
    else if (patch.claudeInChromeBrowser) writeGuides()
    if (patch.browserProfile !== undefined && chromium) void chromium.profileChanged().catch(() => {})
    if (patch.chromeByDefault === true && !process.env.TERMINAI_TEST_BUILD) { const file = join(homedir(), '.claude.json'); try { const d = JSON.parse(readFileSync(file, 'utf8')); if (d.claudeInChromeDefaultEnabled !== true) { d.claudeInChromeDefaultEnabled = true; writeFileSync(`${file}.terminai-tmp`, JSON.stringify(d, null, 2), { mode: 0o600 }); renameSync(`${file}.terminai-tmp`, file) } } catch {} }
    if (win && patch.theme) {
      const theme = getTheme(next.theme)
      win.setBackgroundColor(theme.background)
      // Keep the traffic lights and any native surfaces on the right side of
      // light/dark, or they invert against the new palette.
      nativeTheme.themeSource = theme.dark ? 'dark' : 'light'
      win.setVibrancy(theme.dark ? 'under-window' : 'sidebar')
    }
    return next
  })

  // ---- voice -------------------------------------------------------------
  // Talking to a tab (the mic button next to Shared): see voicechat.ts.
  voiceChat.setTranscriptLookup(transcriptOf)
  app.once('before-quit', () => voiceChat.stopWorker())
  appIpc.handle('voicechat:begin', async () => {
    const mic = process.platform !== 'darwin' || !!process.env.TERMINAI_TEST_BUILD || await systemPreferences.askForMediaAccess('microphone')
    if (!mic) throw new Error('mic')
    return voiceChat.begin()
  })
  appIpc.handle('voicechat:stop', () => voiceChat.stopWorker())
  appIpc.handle('voicechat:transcribe', (_e, { samples }: { samples: Float32Array }) => voiceChat.transcribe(new Float32Array(samples)))
  appIpc.handle('voicechat:speak', (_e, { text }: { text: string }) => voiceChat.speak(String(text).slice(0, 4000)))
  appIpc.handle('voicechat:send', (e, { tabId, text }: { tabId: string; text: string }) => { voiceChat.send(e.sender, tabId, String(text).slice(0, 20000)) })
  appIpc.handle('voicechat:cancel', (_e, { tabId }: { tabId: string }) => voiceChat.cancel(tabId))
  appIpc.handle('voice:speak', async (_e, { text }: { text: string }) => {
    const prefs = store.load().voice
    const { path, engine } = await voice.synthesize(text, prefs)
    return voice.toClip(text, path, engine, activeTabId)
  })
  appIpc.handle('voice:voices', () => availableVoices())
  appIpc.handle('voice:hasElevenKey', () => hasElevenKey())
  appIpc.handle('voice:hasLocal', () => localTts.isAvailable())
  appIpc.handle('voice:elevenVoices', async () => {
    try {
      return { ok: true as const, voices: await listElevenVoices() }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  appIpc.handle('voice:setElevenKey', async (_e, { key }: { key: string }) => {
    const trimmed = key.trim()
    try {
      if (trimmed) {
        // -U updates in place if the item already exists.
        await execFileAsync('security', [
          'add-generic-password',
          '-U',
          '-s',
          KEYCHAIN_SERVICE,
          '-a',
          'clipwave-term',
          '-w',
          trimmed,
        ])
      } else {
        await execFileAsync('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE])
      }
      forgetElevenKey()
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  appIpc.handle('voice:save', async (_e, { path, text }: { path: string; text: string }) => {
    if (!win) return { saved: false }
    const suggested = `${text.slice(0, 48).replace(/[^\w\s-]/g, '').trim() || 'summary'}${
      path.endsWith('.mp3') ? '.mp3' : '.wav'
    }`
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: join(homedir(), 'Downloads', suggested),
    })
    if (canceled || !filePath) return { saved: false }
    await copyFile(path, filePath)
    return { saved: true, filePath }
  })

  // ---- design customisation ---------------------------------------------
  appIpc.handle('design:repo', () => {
    const root = typeof __REPO_ROOT__ === 'string' ? __REPO_ROOT__ : ''
    return { path: root, exists: Boolean(root) && existsSync(join(root, 'DESIGN.md')) }
  })

  // ---- misc --------------------------------------------------------------
  appIpc.handle('dialog:pickFolder', async () => {
    if (!win) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
    })
    return canceled ? null : (filePaths[0] ?? null)
  })
}

export type { VoicePrefs }

app.on('will-quit', () => { try { rmSync(aliveMarker(), { force: true }) } catch {} })
