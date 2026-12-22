import { PaneResizeHandle } from './components/PaneResizeHandle'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { ProjectFilesPane } from './components/ProjectFilesPane'
import { ChatButton } from './components/ChatButton'
import { TeamChat } from './components/TeamChat'
import { NoticeBell } from './components/NoticeCenter'
import { Boundary } from './Boundary'
import { onOverlayOpened, overlayOpened } from './overlay'
import { CleanView } from './components/CleanView'
import { FindBar } from './components/FindBar'
import { FullBrowserPane } from './components/FullBrowserPane'
import { BrowserPane } from './components/BrowserPane'
import { TabRail } from './components/TabRail'
import { TerminalPane } from './components/TerminalPane'
import { VoiceDock } from './components/VoiceDock'
import { SettingsSheet } from './components/SettingsSheet'
import { WelcomeSheet } from './components/WelcomeSheet'
import { WorkspaceSheet } from './components/WorkspaceSheet'
import { TodoSheet } from './components/TodoSheet'
import { RecoverySheet } from './components/RecoverySheet'
import { CloseSheet } from './components/CloseSheet'
import { ShareSheet } from './components/ShareSheet'
import { TabGrid } from './components/TabGrid'
import { AccountMenu } from './components/AccountMenu'
import { PrivacyPill } from './components/PrivacyPill'
import { GuardBanner } from './components/GuardBanner'
import { getTheme, nextTheme } from '../shared/themes'
import * as snapshots from './snapshots'
import { detectQuestion } from '../shared/questions'
import {
  DEFAULT_PREFS,
  groupOf,
  tabLabel,
  RAIL_MIN,
  RAIL_MAX,
  RAIL_DEFAULT,
  type Prefs,
  type TabStatus,
  type TaskActivity,
  type WorkspacePane,
  type SavedTab,
  type TabInfo,
  type VoiceClip,
} from '../shared/types'
import type { JSX } from 'react'

function PaneIcon({kind}: {kind: 'browser' | 'files' | 'team' | 'terminal' | 'todo' | 'chat' | 'settings'}) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind==='settings' ? <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></> : kind==='chat' ? <><path d="M20 11.5a7.5 7.5 0 0 1-11.1 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5Z"/></> : kind==='browser' ? <><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18"/></> : kind==='files' ? <><path d="M4 3h10l5 5v13H4zM14 3v6h5M8 13h7M8 17h7"/></> : kind==='team' ? <><circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 6"/></> : kind==='todo' ? <><path d="M11 6h9M11 12h9M11 18h9"/><path d="m3.5 6 1.5 1.5L8 4.5M3.5 12l1.5 1.5L8 10.5M3.5 18l1.5 1.5L8 16.5"/></> : <><path d="m5 6 6 6-6 6M13 18h6"/></>}
  </svg>
}

/** The sidebar button: a window with the sidebar strip on its side, and a chevron pointing where the sidebar will go
 *  (out towards the edge to hide it, in to show it). */
function SidebarIcon({ side, hidden }: { side: 'left' | 'right'; hidden: boolean }) {
  const left = side === 'left', strip = left ? 'M9 4v16' : 'M15 4v16'
  // Hiding a left sidebar moves it left; showing it brings it back right. Mirrored on the right.
  const pointsLeft = left ? !hidden : hidden
  const cx = left ? 15 : 9, chevron = pointsLeft ? `M${cx + 1.5} 9l-3 3 3 3` : `M${cx - 1.5} 9l3 3-3 3`
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5" /><path d={strip} /><path d={chevron} /></svg>
}

const MAX_CLIPS = 12

/** Push the active palette into CSS custom properties the stylesheet reads. */
function applyThemeVars(prefs: Prefs): void {
  const t = getTheme(prefs.theme)
  const root = document.documentElement.style
  root.setProperty('--bg', t.background)
  root.setProperty('--surface', t.surface)
  root.setProperty('--pane', t.pane)
  root.setProperty('--fg', t.foreground)
  root.setProperty('--dim', t.dim)
  root.setProperty('--accent', t.accent)
  root.setProperty('--border', t.border)
  root.setProperty('--shadow', t.shadow)
  root.setProperty('--ok', t.green)
  root.setProperty('--warn', t.yellow)
  root.setProperty('--danger', t.red)
  root.setProperty('--info', t.blue)
  document.documentElement.style.colorScheme = t.dark ? 'dark' : 'light'
}

export function App(): JSX.Element {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS)
  const prefsRef = useRef(prefs); prefsRef.current = prefs
  const [showChat, setShowChat] = useState(false), [chatUnread, setChatUnread] = useState(0)
  // MacGuard (this Mac's memory guardian) and the chats it paused: tab id -> when.
  const [guard, setGuard] = useState<Awaited<ReturnType<typeof window.term.macguard.state>>>(null)
  useEffect(() => { void window.term.macguard.state().then(setGuard); return window.term.macguard.onState(setGuard) }, [])
  const pausedAt: Record<string, string> = Object.fromEntries((guard?.paused ?? []).map(p => [p.id, p.at || '?']))
  // Chats paused by hand (right-click › Pause in the sidebar).
  const [pausedByYou, setPausedByYou] = useState<Record<string, string>>({})
  useEffect(() => { void window.term.pty.paused().then(setPausedByYou); return window.term.pty.onPaused(setPausedByYou) }, [])
  // A cloud session started in a tab: the tab keeps its link and shows ☁.
  useEffect(() => window.term.pty.onCloud(({ tabId, cloud }) => setTabs(prev => prev.map(t => t.id === tabId ? { ...t, cloud } : t))), [])
  const [settingsSection, setSettingsSection] = useState('general')
  useEffect(() => window.term.teamchat.onOpen(() => setShowChat(true)), [])
  const [ready, setReady] = useState(false)
  useEffect(() => window.term.window.onOpenSettings(section => { if (section) setSettingsSection(section); setShowSettings(true) }), [])
  // Signed in from the website's Open TerminAI: open Sync, which now shows the account.
  useEffect(() => window.term.workspace.onSignedIn(() => setShowTeam(true)), [])
  const [restored, setRestored] = useState(false)
  const [tabs, setTabs] = useState<TabInfo[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  // The tab you are on starts its conversation if it was waiting (asleep, or not started since a restart).
  const restoring = useRef(false)
  useEffect(() => { if (activeId && !restoring.current) void window.term.window.wake(activeId) }, [activeId])
  const [clips, setClips] = useState<VoiceClip[]>([])
  const [playToken, setPlayToken] = useState(0)
  const [speakingId, setSpeakingId] = useState<string | null>(null)
  const workspace = useRef<HTMLDivElement>(null)
  const [compactWorkspace, setCompactWorkspace] = useState(false)
  const [compactPane, setCompactPane] = useState<'terminal' | 'browser' | 'files'>('terminal')
  const [filesDirty, setFilesDirty] = useState(false)
  const [filesWidth, setFilesWidth] = useState(280)
  const [browserWidth, setBrowserWidth] = useState(360)
  const [resizingPane, setResizingPane] = useState(false)
  const [showFiles, setShowFiles] = useState(false)
  const [openFileRequest, setOpenFileRequest] = useState<string | null>(null)
  useEffect(()=>{const open=(id:string,quiet?:string)=>{setOpenFileRequest(id);if(quiet){setToast(`📄 ${quiet} is ready in Files`);return}setShowFiles(true);setBrowserOnly(false);setCompactPane('files')};void window.term.project.pending().then(id=>{if(id)open(id)});return window.term.project.onOpen(open)},[])
  useEffect(() => {
    const element = workspace.current
    if (!element) return
    const observer = new ResizeObserver(() => setCompactWorkspace(element.clientWidth < 850))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const [showTerminal, setShowTerminal] = useState(true)
  const [showBrowser, setShowBrowser] = useState(false)
  // Clean view: tabs switched to the terminal by hand (⇧⌘E or its Terminal button), for this run of the app.
  // Clean view or terminal: one choice for every conversation (⇧⌘E or the switch in any tab), kept in Settings › Clean view.
  const cleanOn = prefs.cleanView
  const [browserOnly, setBrowserOnly] = useState(false)
  // TerminAI Browser inside the browser pane (the real Chromium glued onto it); closing the pane keeps it running hidden.
  const [fullInPane, setFullInPane] = useState(false), [fullClosed, setFullClosed] = useState(false)
  // The browser button pressed while TerminAI Browser starts (or downloads): the pane shows at once and it opens there.
  const [fullOpening, setFullOpening] = useState(false)
  // Popped out into its own window (after being in the pane): the pane says so, with Bring it back and Close.
  const [fullPopped, setFullPopped] = useState(false)
  const wasInPane = useRef(false)
  useEffect(() => {
    const seen = (s: { state?: string; inPane?: boolean; reveal?: boolean } | null) => { const on = !!s?.inPane && s.state === 'running'; setFullInPane(on); if (on) wasInPane.current = true; setFullPopped(!on && s?.state === 'running' && wasInPane.current); if (s?.state !== 'running') wasInPane.current = false; if (on && s?.reveal === false && !shownRef.current) setFullClosed(true)
      else if (on) { setFullOpening(false); setFullClosed(false); setCompactPane('browser') } else if (s?.state === 'running') setFullOpening(false) }
    void window.term.browser.fullStatus().then(seen)
    return window.term.browser.onFullStatus(seen)
  }, [])
  const fullShown = (fullInPane || fullOpening || fullPopped) && !fullClosed
  const shownRef = useRef(false); shownRef.current = fullShown
  useEffect(() => window.term.browser.onFullClose(() => { setFullClosed(true); setCompactPane('terminal') }), [])
  useEffect(()=>window.term.browser.onReveal(()=>{if(!prefsRef.current.browserBeta)return;setShowBrowser(true);setCompactPane('browser')}),[])
  useEffect(() => {
    const tab = tabs.find(tab => tab.id === activeId)
    if (!tab) return
    let cancelled = false
    setShowTerminal(true); setBrowserOnly(false); setCompactPane('terminal')
    void window.term.browser.action('session', { owner: tab.browserKey || tab.id })
      .then(state => { if (!cancelled) setShowBrowser(Boolean(state.tabs?.length)) })
    return () => { cancelled = true }
  }, [activeId])
  // A file opened full size: the files pane alone, until Esc or the button again.
  const [filesOnly, setFilesOnly] = useState(false)
  useEffect(() => { if (!filesOnly) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setFilesOnly(false) }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [filesOnly])
  const terminalVisible = !(filesOnly && showFiles) && showTerminal && !(browserOnly && showBrowser) && (!compactWorkspace || compactPane === 'terminal')
  const filesVisible = showFiles && !(browserOnly && showBrowser) && (!compactWorkspace || compactPane === 'files')
  const browserVisible = !(filesOnly && showFiles) && ((showBrowser && prefs.browserBeta) || fullShown) && (!compactWorkspace || compactPane === 'browser')
  const toggleTerminal = () => {
    setShowTerminal(!terminalVisible); setBrowserOnly(false)
    setCompactPane(terminalVisible ? showBrowser ? 'browser' : showFiles ? 'files' : 'terminal' : 'terminal')
  }
  const toggleBrowserOnly = () => {
    setBrowserOnly(!browserOnly)
    if (browserOnly) setShowTerminal(true)
    setCompactPane(browserOnly ? 'terminal' : 'browser')
  }
  // 17/12: every page of TerminAI Browser, also while it runs hidden: counted on the Browser button; with more than one,
  // the button opens a list to bring any of them into the pane (or close it).
  const [browserPages, setBrowserPages] = useState<{ id: string; title: string; url: string }[]>([])
  const [pagesMenu, setPagesMenu] = useState(false)
  useEffect(() => {
    let stop = false
    const look = () => void window.term.browser.fullPages().then(p => { if (!stop) setBrowserPages(p) }).catch(() => {})
    look(); const t = window.setInterval(look, 5000)
    return () => { stop = true; window.clearInterval(t) }
  }, [])
  useEffect(() => {
    if (!pagesMenu) return
    const off = (e: MouseEvent) => { if (!(e.target as Element)?.closest?.('.tb-browser')) setPagesMenu(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPagesMenu(false) }
    window.addEventListener('mousedown', off); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('keydown', esc) }
  }, [pagesMenu])
  const toggleBrowser = () => {
    // The browser is TerminAI Browser (our Chromium, with extensions and logins); the old built-in one only with the beta setting.
    if (fullInPane || fullOpening) setFullClosed(browserVisible)
    else if (!prefs.browserBeta) { setFullClosed(false); setFullOpening(true); void window.term.browser.openFull().catch(() => setFullOpening(false)) }
    else setShowBrowser(!browserVisible)
    setBrowserOnly(false)
    setCompactPane(browserVisible ? showTerminal ? 'terminal' : showFiles ? 'files' : 'browser' : 'browser')
  }
  /** A click on a notification: the tab that finished, the To-do (or its Activity), the chat, or Settings. */
  // Every new notice shows as a card at the top right for a few seconds (the sound that comes with it is never alone).
  const [card, setCard] = useState<{ id: string; kind: string; title: string; body: string; target?: { tab?: string; open?: string } } | null>(null)
  useEffect(() => window.term.notices.onNew(n => { if (n.read) return; setCard(n) }), [])
  useEffect(() => window.term.teamchat.onScreenPermission(() => setCard({ id: 'screen', kind: 'memory', title: 'Allow screen recording to share your screen',
    body: 'System Settings just opened at Screen Recording: turn TerminAI on, quit and reopen TerminAI, then share again. Without it macOS only lets the call see TerminAI.' })), [])
  useEffect(() => { if (!card) return; const t = window.setTimeout(() => setCard(null), card.id === 'screen' ? 30000 : 7000); return () => window.clearTimeout(t) }, [card])
  const openNotice = (n: { target?: { tab?: string; open?: string } }) => {
    const t = n.target
    if (t?.tab && tabs.some(x => x.id === t.tab)) { setActiveId(t.tab); setShowTerminal(true); setCompactPane('terminal'); return }
    if (t?.open === 'todos') setShowTodos(true)
    else if (t?.open === 'activity') { patchPrefs({ todoActivity: true }); setShowTodos(true) }
    else if (t?.open === 'chat') setShowChat(true)
    else if (t?.open === 'memory') { setSettingsSection('memory'); setShowSettings(true) }
    else if (t?.open === 'updates') { setSettingsSection('general'); setShowSettings(true) }
  }
  /** A top-bar icon moved to a side, before `before` or at the end. */
  const moveTool = (id: string, side: 'left' | 'right', before?: string) => {
    if (id === before) return
    const order = prefs.toolbarOrder.filter(x => x !== id), at = before ? order.indexOf(before) : -1
    if (at >= 0) order.splice(at, 0, id); else {
      // At the end of that side: after its last icon.
      const last = order.map((x, i) => [x, i] as const).filter(([x]) => (side === 'right') === prefs.toolbarRight.includes(x)).pop()
      order.splice(last ? last[1] + 1 : side === 'right' ? order.length : 0, 0, id)
    }
    patchPrefs({ toolbarOrder: order, toolbarRight: side === 'right' ? [...new Set([...prefs.toolbarRight, id])] : prefs.toolbarRight.filter(x => x !== id) })
  }
  const toolDrag = (id: string, side: 'left' | 'right') => ({
    draggable: true,
    onDragStart: (event: React.DragEvent) => { event.dataTransfer.setData('application/x-terminai-tool', id); if (['terminal', 'browser', 'files'].includes(id)) event.dataTransfer.setData('application/x-terminai-pane', id); event.dataTransfer.effectAllowed = 'move' },
    onDragOver: (event: React.DragEvent) => { if (event.dataTransfer.types.includes('application/x-terminai-tool')) event.preventDefault() },
    onDrop: (event: React.DragEvent) => { const from = event.dataTransfer.getData('application/x-terminai-tool'); if (!from) return; event.preventDefault(); event.stopPropagation(); moveTool(from, side, id)
      if (['terminal', 'browser', 'files'].includes(from) && ['terminal', 'browser', 'files'].includes(id) && paneOrder.includes(from as WorkspacePane)) movePane(from as WorkspacePane, id as WorkspacePane) },
  })
  const renderTool = (id: string, side: 'left' | 'right'): React.ReactNode => {
    if (prefs.hiddenToolbarItems.includes(id)) return null
    const drag = toolDrag(id, side)
    if (id === 'browser' && browserPages.length) {
      const n = browserPages.length
      const show = (pageId: string) => { setPagesMenu(false); void window.term.browser.fullShowPage(pageId).then(() => { if (!browserVisible) toggleBrowser() }) }
      return <div key={id} className="tb-browser">
        <button className="btn icon no-drag tb-browser-btn" {...drag} aria-label={`Browser, ${n} ${n === 1 ? 'page' : 'pages'} open`} aria-pressed={browserVisible} aria-haspopup={n > 1 ? 'menu' : undefined}
          title={`TerminAI Browser · ${n} ${n === 1 ? 'page' : 'pages'} open${browserVisible ? '' : ' (hidden)'} · ${n > 1 ? 'click to choose one' : 'click to show/hide'}`}
          onClick={() => n > 1 ? setPagesMenu(v => !v) : toggleBrowser()}><PaneIcon kind="browser" /><span className="nc-count">{n}</span></button>
        {pagesMenu && <div className={`tb-pages ${side === 'right' ? 'from-right' : ''}`} role="menu" aria-label="TerminAI Browser pages">
          <button role="menuitem" className="tb-pages-toggle" onClick={() => { setPagesMenu(false); toggleBrowser() }}>{browserVisible ? 'Hide the browser' : 'Show the browser'}</button>
          {browserPages.map(p => <div key={p.id} className="tb-page">
            <button role="menuitem" onClick={() => show(p.id)} title={p.url}><strong>{p.title}</strong><small>{(() => { try { return new URL(p.url).host } catch { return p.url } })()}</small></button>
            <button className="tb-page-x" aria-label={`Close ${p.title}`} title="Close this page" onClick={() => void window.term.browser.fullClosePage(p.id).then(() => setBrowserPages(list => list.filter(x => x.id !== p.id)))}>×</button>
          </div>)}
        </div>}
      </div>
    }
    if (id === 'terminal' || id === 'browser' || id === 'files') {
      const pane = id as WorkspacePane
      return <button key={id} className="btn icon no-drag" {...drag}
        aria-label={pane === 'terminal' ? 'Terminal' : pane === 'browser' ? 'Browser' : 'Files'}
        aria-pressed={({ terminal: terminalVisible, browser: browserVisible, files: filesVisible })[pane]}
        title={`${pane === 'terminal' ? 'Terminal' : pane === 'browser' ? 'Browser' : 'Files'} · click to show/hide · drag to move`}
        onClick={({ terminal: toggleTerminal, browser: toggleBrowser, files: toggleFiles })[pane]}
        onKeyDown={event => { if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { event.preventDefault(); stepPane(pane, event.key === 'ArrowLeft' ? -1 : 1) } }}><PaneIcon kind={pane} /></button>
    }
    if (id === 'team') return <button key={id} className="btn icon no-drag" {...drag} aria-label="Sync" title="Sync notes and conversations" onClick={() => setShowTeam(true)}><PaneIcon kind="team" /></button>
    if (id === 'settings') return <button key={id} className="btn icon no-drag" {...drag} aria-label="Settings" title="Settings  ⌘," aria-pressed={showSettings} onClick={() => setShowSettings(value => !value)}><PaneIcon kind="settings" /></button>
    if (id === 'notices') return <NoticeBell key={id} drag={drag} onOpen={openNotice} />
    // MacGuard (this Mac's memory guardian): its level as a coloured dot and how many chats it paused; opens its panel.
    if (id === 'macguard') return guard ? <button key={id} className="btn icon no-drag toolbar-guard" {...drag} aria-label={`MacGuard: ${guard.off ? 'paused' : guard.running ? ['OK', 'Warning', 'Critical'][guard.level] : 'not running'}${guard.paused.length ? `, ${guard.paused.length} paused` : ''}`} title={`MacGuard · ${guard.off ? `paused${guard.off.until ? ` until ${new Date(guard.off.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}` : guard.running ? ['OK', 'Warning', 'Critical'][guard.level] : 'not running'}${guard.paused.length ? ` · ${guard.paused.length} chat${guard.paused.length > 1 ? 's' : ''} paused` : ''}`} onClick={() => { setSettingsSection('memory'); setShowSettings(true) }}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6Z" /></svg>
      <span className={`guard-level l${guard.off ? 'p' : guard.running ? guard.level : 's'}`} aria-hidden="true" />{guard.paused.length > 0 && <span className="corner-count toolbar-count">{guard.paused.length}</span>}</button> : null
    // The team chat sits beside the bell, where the other notices are.
    if (id === 'chat') return <button key={id} className={`btn icon no-drag toolbar-chat${showChat ? ' on' : ''}`} {...drag} aria-label={chatUnread ? `Team chat, ${chatUnread} unread` : 'Team chat'} title="Team chat and files" aria-pressed={showChat} onClick={() => setShowChat(v => !v)}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-11.1 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5Z" /></svg>
      {chatUnread > 0 && <span className="corner-count toolbar-count">{chatUnread > 99 ? '99+' : chatUnread}</span>}</button>
    if (id === 'todo') return <button key={id} className="btn icon no-drag todo-button" {...drag} aria-label={todosUnseen ? `To-do, ${todosUnseen} changed by the other person` : 'To-do'} title={todosUnseen ? `To-do · ${todosUnseen} changed` : 'To-do'} aria-pressed={showTodos} onClick={() => setShowTodos(value => !value)}><PaneIcon kind="todo" />{todosUnseen > 0 && <span className="todo-button-dot" aria-hidden="true" />}</button>
    if (id === 'maximize') return <button key={id} className="btn icon no-drag" {...drag} title="Maximise or restore window" aria-label="Maximise or restore window" onClick={() => void window.term.window.toggleMaximize()}>↗</button>
    if (id === 'sessions') return <button key={id} className="btn icon no-drag" {...drag} aria-label="All sessions" title="All sessions  ⌘G" onClick={() => setShowGrid(g => !g)}>⊞</button>
    if (id === 'sidebar') return <button key={id} className="btn icon no-drag" {...drag} aria-label={prefs.railHidden ? 'Show sidebar' : 'Hide sidebar'} title={`${prefs.railHidden ? 'Show' : 'Hide'} sidebar  ⌘S`} onClick={() => patchPrefs({ railHidden: !prefs.railHidden })}><SidebarIcon side={prefs.railSide === 'right' ? 'right' : 'left'} hidden={prefs.railHidden} /></button>
    return null
  }
  const toggleFiles = () => {
    if (filesVisible && filesDirty && !window.confirm('Discard unsaved file changes?')) return
    setShowFiles(!filesVisible); setBrowserOnly(false); if (filesVisible) setFilesOnly(false)
    setCompactPane(filesVisible ? showTerminal ? 'terminal' : showBrowser ? 'browser' : 'files' : 'files')
  }

  const [showToolbar, setShowToolbar] = useState(false)
  useEffect(() => { if (showToolbar) overlayOpened('toolbar') }, [showToolbar])
  // Tabs the partner's agent wrote into, by renderer tab id: outlined in the sidebar until opened.
  const [incoming, setIncoming] = useState<Record<string, string>>({})
  // The tab's id is its pty's, as in the notices' focus requests.
  useEffect(() => window.term.team.onIncoming(({ tabId, from }) => setIncoming(v => ({ ...v, [tabId]: from }))), [])
  useEffect(() => { if (activeId && incoming[activeId]) setIncoming(({ [activeId]: _, ...rest }) => rest) }, [activeId, incoming])
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => { void window.term.window.fullscreen().then(setFullscreen); return window.term.window.onFullscreen(setFullscreen) }, [])
  // Settings, Sync (Team), To-do and All sessions are one at a time: opening one closes whichever was open.
  type Sheet = 'settings' | 'team' | 'todos' | 'grid'
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const sheetSetter = (name: Sheet) => (value: boolean | ((open: boolean) => boolean)) =>
    setSheet(current => { const open = typeof value === 'function' ? value(current === name) : value; return open ? name : current === name ? null : current })
  const showSettings = sheet === 'settings', setShowSettings = sheetSetter('settings')
  const showTeam = sheet === 'team', setShowTeam = sheetSetter('team')
  const showTodos = sheet === 'todos', setShowTodos = sheetSetter('todos')
  const showGrid = sheet === 'grid', setShowGrid = sheetSetter('grid')
  // Opening a sheet closes the notifications and the toolbar menu; opening one of those closes the sheet.
  useEffect(() => { if (sheet) overlayOpened('sheet') }, [sheet])
  useEffect(() => onOverlayOpened(name => { if (name !== 'sheet') setSheet(null); if (name !== 'toolbar') setShowToolbar(false) }), [])
  // Shared tasks the other person changed and this one has not looked at yet: a dot on the To-do button.
  const [todosUnseen, setTodosUnseen] = useState(0)
  // Every change to the shared tasks, both people's: the bell counts the other one's since the Activity panel last showed them.
  const [activity, setActivity] = useState<TaskActivity[]>([])
  // The other Mac's edits as they come in, top right inside the window; a click opens the Activity panel.
  const [notice, setNotice] = useState<{ text: string; mention: boolean } | null>(null)
  useEffect(() => {
    const count = () => {
      void window.term.todos.list().then(list => setTodosUnseen(list.unseen.length)).catch(() => {})
      void window.term.todos.activity().then(setActivity).catch(() => {})
    }
    count()
    const offChanged = window.term.todos.onChanged(count), offOpen = window.term.todos.onOpen(() => setShowTodos(true))
    const offNotice = window.term.todos.onNotice(setNotice)
    return () => { offChanged(); offOpen(); offNotice() }
  }, [])
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 9000); return () => clearTimeout(t) }, [notice])
  const [toast, setToast] = useState<string | null>(null)
  const [railWidth, setRailWidth] = useState(DEFAULT_PREFS.railWidth)
  const closedTabs = useRef<SavedTab[]>([])
  const [filter, setFilter] = useState('')
  const [filterOpen, setFilterOpen] = useState(false)
  // ⌘F: the find bar over the conversation (inside it) with the same words filtering the sidebar's titles.
  const [findOpen, setFindOpen] = useState(false)
  // With the find bar, the sidebar narrows to matching titles only when some match (no empty sidebar while searching text).
  const titleHits = filter ? tabs.filter(t => `${tabLabel(t)} ${t.cwd}`.toLowerCase().includes(filter.toLowerCase())).length : 0
  // Tabs from a run that never quit cleanly, waiting for the user's say-so.
  const [recovery, setRecovery] = useState<SavedTab[] | null>(null)
  // Tab whose close is waiting on the user: an agent is still running in it.
  const [confirmClose, setConfirmClose] = useState<{ id: string; kind: string } | null>(null)
  // Share with…: the conversation whose picker is open (right-click › Share with…).
  const [shareFor, setShareFor] = useState<string | null>(null)

  // Kept in refs so the global key handler never closes over stale state.
  const tabsRef = useRef<TabInfo[]>([])
  const activeRef = useRef<string | null>(null)
  tabsRef.current = tabs
  activeRef.current = activeId

  const theme = getTheme(prefs.theme)

  // ---- prefs -------------------------------------------------------------
  useEffect(() => {
    void window.term.prefs.get().then((p) => {
      setPrefs(p)
      setRailWidth(p.railWidth)
      applyThemeVars(p)
      setReady(true)
    })
  }, [])

  const patchPrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => {
      const next = {
        ...prev,
        ...patch,
        voice: { ...prev.voice, ...(patch.voice ?? {}) },
      }
      applyThemeVars(next)
      void window.term.prefs.set(patch)
      return next
    })
  }, [])

  const paneOrder = prefs.paneOrder
  const visiblePanes = paneOrder.filter(pane => ({ terminal: terminalVisible, browser: browserVisible, files: filesVisible })[pane])
  const filesSide = visiblePanes.indexOf('files') === visiblePanes.length - 1 ? 'right' : 'left'
  const browserSide = visiblePanes.indexOf('browser') === visiblePanes.length - 1 ? 'right' : 'left'
  const movePane = (pane: WorkspacePane, target: WorkspacePane) => {
    if (pane === target) return
    const next = [...paneOrder]
    next.splice(paneOrder.indexOf(target), 0, ...next.splice(paneOrder.indexOf(pane), 1))
    patchPrefs({ paneOrder: next })
  }
  // Drag a pane by the grip at its top onto another pane to swap their places (Files in the middle, say).
  const [paneDrag, setPaneDrag] = useState<WorkspacePane | null>(null)
  const paneDrop = (pane: WorkspacePane) => ({
    onDragOver: (event: React.DragEvent) => { if (event.dataTransfer.types.includes('application/x-terminai-pane')) event.preventDefault() },
    onDrop: (event: React.DragEvent) => { const from = event.dataTransfer.getData('application/x-terminai-pane') as WorkspacePane; if (!from) return; event.preventDefault(); setPaneDrag(null); movePane(from, pane) },
  })
  const paneGrip = (pane: WorkspacePane, label: string) => visiblePanes.length > 1 && !compactWorkspace
    ? <div className="pane-grip no-drag" draggable title={`Drag to move ${label}`} aria-label={`Move ${label}`}
        onDragStart={event => { event.dataTransfer.setData('application/x-terminai-pane', pane); event.dataTransfer.effectAllowed = 'move'; setPaneDrag(pane) }}
        onDragEnd={() => setPaneDrag(null)}><i /></div> : null
  const stepPane = (pane: WorkspacePane, direction: number) => {
    const target = paneOrder[paneOrder.indexOf(pane) + direction]
    if (target) movePane(pane, target)
  }

  // ---- tabs --------------------------------------------------------------
  const newTab = useCallback(async (cwd?: string, restore?: SavedTab, start = false) => {
    const browserKey = restore?.browserKey || crypto.randomUUID()
    const { id, cwd: realCwd } = await window.term.pty.create({
      cwd, browserKey,
      cols: 80,
      rows: 24,
    })
    const now = Date.now()
    const tab: TabInfo = {
      id, browserKey,
      customTitle: restore?.customTitle || restore?.name, group: restore?.group, color: restore?.color, autoFiles: restore?.autoFiles, autoBrowser: restore?.autoBrowser, share: restore?.share, hidden: restore?.hidden,
      agent: restore?.agent, agentSession: restore?.agentSession, agentArgs: restore?.agentArgs,
      title: restore?.title || realCwd.split('/').filter(Boolean).slice(-1)[0] || 'shell',
      cwd: realCwd,
      process: '',
      status: 'ready',
      usedClaude: false,
      exited: false,
      createdAt: now,
      // Focus time carries across restarts; the session age deliberately does not.
      focusedMs: restore?.focusedMs ?? 0,
      lastActiveAt: now,
      activityAt: restore?.activityAt ?? now,
      notes: restore?.notes ?? '',
      claudeSession: '',
    }
    // New conversations start at the top of the sidebar; restored ones keep their saved order.
    // At the bottom or the top (Settings › New chats go); with folders in the sidebar, of its own folder, so the folders stay where they are.
    setTabs((prev) => {
      if (restore) return [...prev, tab]
      const top = prefsRef.current.newTabsAt === 'top', key = groupOf(tab)
      const mates = prefsRef.current.groupByFolder ? prev.map((t, i) => groupOf(t) === key ? i : -1).filter((i) => i >= 0) : []
      if (!mates.length) return top ? [tab, ...prev] : [...prev, tab]
      const at = top ? mates[0] : mates[mates.length - 1] + 1
      return [...prev.slice(0, at), tab, ...prev.slice(at)]
    })
    setActiveId(id)

    const kind = restore?.agent || (restore?.claude ? 'claude' : '')
    if (kind && restore) {
      const sessionId = restore.agentSession || restore.claudeSession || ''
      const cmd = await window.term.pty.resumeCommand({ kind, sessionId, args: restore.agentArgs, cwd: realCwd, fresh: restore.fresh === true })
      setTabs(prev => prev.map(t=>t.id===id?{...t, agent:kind, agentSession:sessionId, agentArgs:restore.agentArgs||[]}:t))
      window.term.pty.exec(id, cmd, { continue: restore.wasWorking === true, later: restore.later === true })
    } else if (start) {
      // A tab you open starts the agent chosen in Settings, by default Claude Code with permissions skipped.
      const agent = prefsRef.current.newTabAgent
      const cmd = agent === 'claude' ? 'claude --dangerously-skip-permissions' : agent === 'codex' ? 'codex --dangerously-bypass-approvals-and-sandbox' : agent === 'custom' ? prefsRef.current.newTabCommand.trim() : ''
      if (cmd) window.term.pty.exec(id, cmd)
    }
    return id
  }, [])

  /**
   * Take over a shell that is still running from before the window closed. No
   * spawn, and deliberately no `claude --resume`: the conversation was never
   * interrupted, so typing anything into it would land in a live prompt.
   * In the background (a tab opened by `terminai open`) the tab in view stays.
   */
  const adoptTab = useCallback((live: { id: string; cwd: string }, restore?: SavedTab, background = false) => {
    const now = Date.now()
    // Once only: a control adoption can race the launch-time adoption of the same shell.
    setTabs((prev) => prev.some((t) => t.id === live.id) ? prev : [
      ...prev,
      {
        id: live.id,
        customTitle: restore?.customTitle || restore?.name, group: restore?.group, color: restore?.color, autoFiles: restore?.autoFiles, autoBrowser: restore?.autoBrowser, share: restore?.share, hidden: restore?.hidden,
      browserKey: restore?.browserKey || live.id,
      agent: restore?.agent, agentSession: restore?.agentSession, agentArgs: restore?.agentArgs,
      title: restore?.title || live.cwd.split('/').filter(Boolean).slice(-1)[0] || 'shell',
        cwd: live.cwd,
        process: '',
        status: 'ready',
        usedClaude: false,
        exited: false,
        createdAt: now,
        focusedMs: restore?.focusedMs ?? 0,
        lastActiveAt: now,
        activityAt: restore?.activityAt ?? now,
        notes: restore?.notes ?? '',
        claudeSession: '',
      },
    ])
    if (!background) setActiveId(live.id)
  }, [])

  const dropTab = useCallback((id: string) => {
    const tab = tabsRef.current.find(t=>t.id===id)
    if (tab) closedTabs.current = [{...tab, ptyId: tab.id, claude: tab.usedClaude}, ...closedTabs.current].slice(0,10)
    window.term.pty.close(id)
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id)
      setActiveId((cur) => {
        if (cur !== id) return cur
        const idx = prev.findIndex((t) => t.id === id)
        return next[Math.min(idx, next.length - 1)]?.id ?? null
      })
      return next
    })
  }, [])

  const closeTab = useCallback(async (id: string) => {
    // A failed look at the agent must not leave the tab stuck open.
    const agent = await window.term.pty.agent(id).catch(() => null)
    if (agent?.alive) setConfirmClose({ id, kind: agent.kind })
    else dropTab(id)
  }, [dropTab])

  // Restore the previous session's tabs, or open one in $HOME on a first run.
  const reopenTab = useCallback(async () => {
    const saved = closedTabs.current.shift()
    if (!saved) {
      setToast('Nothing to reopen')
      setTimeout(() => setToast(null), 2500)
      return
    }
    const live = saved.ptyId ? await window.term.pty.unclose(saved.ptyId) : null
    if (live) adoptTab(live, saved); else await newTab(saved.cwd, saved)
  }, [adoptTab, newTab])

  const restoreTabs = useCallback(async (savedTabs: SavedTab[], live: Map<string, { id: string; cwd: string }>) => {
    const taken = new Set<string>()

    // Tabs saved before the app learned to mint session ids have none, and
    // `--continue` would put every one of them on the newest conversation in
    // the folder. Deal them the folder's conversations instead, newest to the
    // tab nearest the top, so each comes back somewhere different.
    const needIds = savedTabs.filter((t) => t.claude && !t.claudeSession)
    const dealt = new Map<SavedTab, string>()
    // Never a conversation another tab already holds: two Claude Codes on one conversation write over each other.
    const held = new Set(savedTabs.flatMap((t) => [t.claudeSession, t.agentSession]).filter((x): x is string => !!x))
    for (const cwd of new Set(needIds.map((t) => t.cwd))) {
      const forCwd = needIds.filter((t) => t.cwd === cwd)
      const ids = (await window.term.pty.recentSessions(cwd, forCwd.length + held.size)).filter((id) => !held.has(id))
      forCwd.forEach((t, i) => ids[i] && dealt.set(t, ids[i]))
    }

    // The tab you were on when TerminAI quit (new tabs go to the top, so it is not always the last in the list).
    const saidOpen = savedTabs.findIndex(t => t.open), openIdx = saidOpen >= 0 ? saidOpen : savedTabs.length - 1
    let frontId: string | undefined
    restoring.current = true
    try { for (const [i, raw] of savedTabs.entries()) {
      // After a restart the open tab and the ones that were working come back at once; the rest start when opened (or
      // messaged). Starting all of them at once (52 tabs: 52 Claude Codes, each with its MCP servers and its whole history)
      // froze the Mac for minutes and could sign Claude out. Settings › Resume every conversation brings back the old way.
      // Left without a conversation in a folder other tabs work in: it starts a new one, since `--continue` would take theirs.
      const fresh = !!raw.claude && !raw.claudeSession && !raw.agentSession && !dealt.has(raw) && savedTabs.some((o) => o !== raw && o.cwd === raw.cwd)
      const t = { ...(dealt.has(raw) ? { ...raw, claudeSession: dealt.get(raw) } : raw), later: !prefsRef.current.resumeAll && i !== openIdx && !raw.wasWorking && !raw.wasAlive, fresh }
      const running = t.ptyId ? live.get(t.ptyId) : undefined
      let id: string | undefined
      if (running) {
        taken.add(running.id)
        adoptTab(running, t); id = running.id
      } else {
        id = await newTab(t.cwd, t)
      }
      if (i === openIdx && id) frontId = id
    } } finally { restoring.current = false }
    // Back on the tab you were on.
    if (frontId) setActiveId(frontId)

    // A session with no saved tab: opened and then closed out of prefs, or
    // prefs lost. Still a running shell, so surface it rather than orphan it.
    for (const s of live.values()) if (!taken.has(s.id)) adoptTab(s)

    if (!savedTabs.length && !live.size) await newTab()
  }, [newTab, adoptTab])

  const bootstrapped = useRef(false)
  useEffect(() => {
    if (!ready || bootstrapped.current) return
    bootstrapped.current = true
    void (async () => {
      // Shells outlive the window on macOS, so prefer adopting one over
      // restarting it. After a real quit this list is empty and every tab
      // takes the spawn-and-resume path in restoreTabs.
      const live = new Map((await window.term.pty.list()).map((s) => [s.id, s]))
      const launch = await window.term.app.launch()
      // The last run never said goodbye (crash, force quit, reboot): ask before
      // spinning every session back up. Tabs are not persisted until restored,
      // so an unanswered prompt cannot wipe the list it is offering.
      if (launch.crashed && prefs.tabs.length && !live.size) { setRecovery(prefs.tabs); return }
      await restoreTabs(prefs.tabs, live)
      setRestored(true)
    })()
  }, [ready, prefs.tabs, restoreTabs])

  // Persist the tab set. Keyed on the saved fields alone: `tabs` also carries
  // live status, which changes several times a second, and writing prefs.json
  // at that rate would hammer the disk for no gain.
  const saved = tabs.map((t) => ({
    ptyId: t.id,
    cwd: t.cwd,
    title: t.title,
    customTitle: t.customTitle,
    // The name field older builds read and wrote, kept so prefs stay interchangeable.
    name: t.customTitle,
    group: t.group,
    color: t.color || undefined,
    autoFiles: t.autoFiles, autoBrowser: t.autoBrowser,
    share: t.share,
    hidden: t.hidden || undefined,
    browserKey: t.browserKey || t.id,
    agent: t.agent, agentSession: t.agentSession, agentArgs: t.agentArgs,
    notes: t.notes,
    focusedMs: t.focusedMs,
    activityAt: t.activityAt,
    claude: t.usedClaude,
    claudeSession: t.claudeSession,
    cloud: t.cloud,
  }))
  const savedKey = JSON.stringify(saved)
  const lastSaved = useRef('')
  useEffect(() => {
    if (!ready || !restored || !bootstrapped.current) return
    if (savedKey === lastSaved.current) return
    lastSaved.current = savedKey
    void window.term.prefs.set({ tabs: JSON.parse(savedKey) as SavedTab[] })
  }, [savedKey, ready, restored])

  useEffect(() => {
    window.term.tabs.setActive(activeId)
  }, [activeId])

  // Requests from `terminai` (src/main/control.ts). Refs, not state: the
  // listener is registered once and must see the current tab list.
  useEffect(() => window.term.tabs.onRequest((kind, input) => {
    if (kind === 'adopt') {
      adoptTab({ id: input.id, cwd: input.cwd }, input, input.background !== false)
      return true
    }
    // `terminai ui …`: an agent opens a part of TerminAI for the person (the To-do on a product, Settings, Sync, the chat).
    if (kind === 'ui') {
      const what = String(input?.panel ?? '')
      if (what === 'todo' || what === 'todos') { if (typeof input?.product === 'string') patchPrefs({ todoProducts: input.product ? [input.product] : [] }); setShowTodos(true) }
      else if (what === 'settings') { if (typeof input?.section === 'string') setSettingsSection(input.section); setShowSettings(true) }
      else if (what === 'sync') setShowTeam(true)
      else if (what === 'chat') setShowChat(true)
      else if (what === 'close') { setShowTodos(false); setShowSettings(false); setShowTeam(false); setShowChat(false) }
      else return null
      return true
    }
    if (!tabsRef.current.some((t) => t.id === input?.id)) return null
    if (kind === 'read') return snapshots.snapshot(input.id, input.lines)
    // Yesterday's requests session (src/main/index.ts requestsTab): out of the rail, still under its folder heading.
    if (kind === 'hide') { setTabs(prev => prev.map(t => t.id === input.id ? { ...t, hidden: true } : t)); return true }
    if (kind === 'close') {
      dropTab(input.id)
      return true
    }
    if (kind === 'focus') {
      setActiveId(input.id)
      setShowTerminal(true); setBrowserOnly(false); setCompactPane('terminal')
      return true
    }
    return null
  }), [adoptTab, dropTab])

  // Bank the time the outgoing tab spent focused, and start the incoming one's
  // clock. Doing it on switch rather than on a timer keeps it exact and cheap.
  const prevActive = useRef<string | null>(null)
  useEffect(() => {
    const now = Date.now()
    const leaving = prevActive.current
    prevActive.current = activeId
    if (leaving === activeId) return
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id === leaving) return { ...t, focusedMs: t.focusedMs + (now - t.lastActiveAt) }
        if (t.id === activeId) return { ...t, lastActiveAt: now }
        return t
      }),
    )
  }, [activeId])

  // A dead PTY marks its row rather than yanking it out from under the user.
  useEffect(() => {
    return window.term.pty.onExit((id) => {
      setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, exited: true } : t)))
    })
  }, [])

  // Poll the foreground process so each row can show what it's doing.
  useEffect(() => {
    const iv = setInterval(() => {
      void (async () => {
        const live = tabsRef.current.filter((t) => !t.exited)
        if (!live.length) return
        const seen = await Promise.all(
          live.map(async (t) => {
            // Only the renderer can read the rendered screen, so detect a
            // standing prompt here and tell main, which lets `statusOf` (and so
            // `terminai list`) report it. Overlay it locally too, so the rail
            // lights up this tick instead of the next.
            const question = detectQuestion(snapshots.snapshot(t.id, 30))
            window.term.pty.setQuestion(t.id, question)
            const base = await window.term.pty.status(t.id)
            return {
            id: t.id,
            process: await window.term.pty.process(t.id),
            status: (question ? 'question' : base) as TabStatus,
            agent: await window.term.pty.agent(t.id),
            usedClaude: await window.term.pty.usedClaude(t.id),
            cwd: await window.term.pty.cwd(t.id),
            // Only worth a read once Claude has actually run here; before that
            // there is no id file to find.
            claudeSession: t.usedClaude ? await window.term.pty.claudeSession(t.id) : '',
            }
          }),
        )
        setTabs((prev) =>
          prev.map((t) => {
            const s = seen.find((x) => x.id === t.id)
            if (!s) return t
            // A tab that switched between Claude and Codex must not carry the other one's session id.
            const agent = s.agent.kind || t.agent
            const agentSession = s.agent.sessionId || (agent === t.agent ? t.agentSession : '')
            // Only a real change makes a new tab object: replacing every agent tab on each 800 ms poll re-rendered the
            // whole window non-stop (with a dozen agent tabs open, a steady load on the renderer).
            const changed = (!!s.agent.kind && (agent !== t.agent || agentSession !== t.agentSession || s.agent.alive !== t.agentAlive ||
                JSON.stringify(s.agent.args) !== JSON.stringify(t.agentArgs))) ||
              s.process !== t.process ||
              s.cwd !== t.cwd ||
              s.status !== t.status ||
              s.usedClaude !== t.usedClaude ||
              (s.claudeSession !== '' && s.claudeSession !== t.claudeSession)
            return changed
              ? {
                  ...t,
                  process: s.process,
                  cwd: s.cwd,
                  status: s.status,
                  // Starting or finishing a turn is activity; a question waiting is too.
                  activityAt: s.status !== t.status && (s.status !== 'ready' || t.status === 'working') ? Date.now() : t.activityAt,
                  agent, agentSession, agentArgs: s.agent.kind ? s.agent.args : t.agentArgs,
                  agentAlive: s.agent.alive,
                  usedClaude: s.usedClaude,
                  claudeSession: s.claudeSession || t.claudeSession,
                }
              : t
          }),
        )
      })()
      // Fast enough that "working" turning into "wants you" reads as immediate.
    }, 800)
    return () => clearInterval(iv)
  }, [])

  const setTitle = useCallback((id: string, title: string) => {
    const clean = title.trim()
    if (!clean) return
    // Always kept, under any name the session was given: clearing the name brings it back.
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, title: clean } : t)))
  }, [])

  // ---- voice -------------------------------------------------------------
  useEffect(() => {
    const offClip = window.term.voice.onClip((clip) => {
      setClips((prev) => [clip, ...prev].slice(0, MAX_CLIPS))
      if (prefs.voice.autoplay) setPlayToken((n) => n + 1)
    })
    const offErr = window.term.voice.onError((message) => {
      setToast(`Voice: ${message}`)
      setTimeout(() => setToast(null), 4500)
    })
    return () => {
      offClip()
      offErr()
    }
  }, [prefs.voice.autoplay])

  const onPlayingChange = useCallback((clip: VoiceClip | null) => {
    setSpeakingId(clip?.tabId ?? null)
  }, [])

  const reorderTabs = useCallback((from: number, to: number) => {
    setTabs((prev) => {
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      if (moved) next.splice(to, 0, moved)
      return next
    })
  }, [])

  const setNotes = useCallback((id: string, notes: string) => {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, notes } : t)))
  }, [])

  /**
   * Opens a tab in this app's own source tree and starts Claude Code there,
   * pointed at DESIGN.md. That file tells it what is safe to restyle, what must
   * keep working, and to run scripts/apply.sh — which rebuilds, reinstalls and
   * relaunches the app, ending this very session in the process.
   */
  const customizeDesign = useCallback(async () => {
    const repo = await window.term.design.repo()
    if (!repo.exists) {
      setToast("Cannot find this app's source tree to edit")
      setTimeout(() => setToast(null), 4500)
      return
    }
    setShowSettings(false)
    const id = await newTab(repo.path)
    // Give the login shell a moment to print its prompt before typing at it.
    setTimeout(() => {
      window.term.pty.write(
        id,
        "claude 'Read DESIGN.md first, then help me restyle this terminal. Ask me what I want to change.'\r",
      )
    }, 700)
  }, [newTab])

  // ---- rail resize -------------------------------------------------------
  // Pointer capture rather than window listeners, so the drag keeps tracking
  // once the cursor crosses into the terminal pane, which has its own handlers.
  // Width is tracked in local state during the drag and only written to
  // prefs.json on release.
  const startDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      const handle = e.currentTarget
      handle.setPointerCapture(e.pointerId)
      const originX = e.clientX
      const originW = railWidth
      let latest = railWidth

      // With the rail on the right, dragging left is what widens it, so the
      // delta is inverted on that side.
      const sign = prefs.railSide === 'right' ? -1 : 1
      const move = (ev: PointerEvent): void => {
        latest = Math.min(
          RAIL_MAX,
          Math.max(RAIL_MIN, Math.round(originW + sign * (ev.clientX - originX))),
        )
        setRailWidth(latest)
      }
      const up = (): void => {
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', up)
        patchPrefs({ railWidth: latest })
      }
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', up)
    },
    [railWidth, patchPrefs, prefs.railSide],
  )

  // A file dropped anywhere but a terminal would otherwise make the window
  // navigate to it, replacing the whole app with the file's contents.
  useEffect(() => {
    const swallow = (e: DragEvent): void => e.preventDefault()
    window.addEventListener('dragover', swallow)
    window.addEventListener('drop', swallow)
    return () => {
      window.removeEventListener('dragover', swallow)
      window.removeEventListener('drop', swallow)
    }
  }, [])

  // ---- keybindings -------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const list = tabsRef.current
      const cur = list.findIndex((t) => t.id === activeRef.current)
      // ⌥⌘L: the panes side by side or one above the other.
      if (e.metaKey && e.altKey && !e.shiftKey && !e.ctrlKey && e.code === 'KeyL') { e.preventDefault(); void patchPrefs({ paneStack: !prefsRef.current.paneStack }); return }
      if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'e' && activeRef.current) {
        e.preventDefault(); void patchPrefs({ cleanView: !prefsRef.current.cleanView }); return
      }

      // ⌃⇥ / ⌃⇧⇥ cycle. Everything else here is ⌘-based, which no TUI claims.
      if (e.ctrlKey && e.key === 'Tab' && list.length) {
        e.preventDefault()
        const step = e.shiftKey ? -1 : 1
        setActiveId(list[(cur + step + list.length) % list.length]!.id)
        return
      }

      if (!e.metaKey) return

      // Terminal.app and iTerm both use ⌘⇧[ / ⌘⇧] to walk tabs. Shift turns the
      // brackets into braces on a US layout, so both forms have to be accepted.
      if (list.length && ['[', ']', '{', '}'].includes(e.key)) {
        e.preventDefault()
        const step = e.key === '[' || e.key === '{' ? -1 : 1
        setActiveId(list[(cur + step + list.length) % list.length]!.id)
        return
      }

      if (e.key.toLowerCase() === 't' && e.shiftKey) { e.preventDefault(); void reopenTab(); return }
      // Opens, never closes (Escape in the field does that); pressed again it takes the field back.
      if (e.key.toLowerCase() === 'f') { e.preventDefault(); setFilterOpen(true); setFindOpen(true); const field = document.querySelector<HTMLInputElement>('.find-input'); field?.focus(); field?.select(); return }
      switch (e.key) {
        // ⌘N as in Livio's build: a new tab in the current folder, like ⌘T.
        case 'n':
        case 't':
          e.preventDefault()
          void newTab(list[cur]?.cwd, undefined, true)
          break
        case 'w':
          e.preventDefault()
          if (activeRef.current) closeTab(activeRef.current)
          break
        case ',':
          e.preventDefault()
          setShowSettings((s) => !s)
          break
        case 'g':
        case 'G':
          e.preventDefault()
          setShowGrid((g) => !g)
          break
        case 'L':
        case 'l':
          if (!e.shiftKey) return
          e.preventDefault()
          patchPrefs({ theme: nextTheme(prefs.theme) })
          break
        case 'S':
        case 's':
        case 'ß': // ⌥S on a US layout reports as ß
          e.preventDefault()
          // ⇧⌘S replays the last summary, ⌥⌘S swaps the rail's edge, and plain
          // ⌘S collapses it.
          if (e.shiftKey) setPlayToken((n) => n + 1)
          else if (e.altKey)
            patchPrefs({
              railSide: prefs.railSide === 'right' ? 'left' : 'right',
            })
          else patchPrefs({ railHidden: !prefs.railHidden })
          break
        case 'd':
        case 'D':
          e.preventDefault()
          patchPrefs({ voiceDockHidden: !prefs.voiceDockHidden })
          break
        case 'm':
        case 'M':
          // Plain ⌘M is macOS's minimize, so mute takes the shifted form.
          if (!e.shiftKey) return
          e.preventDefault()
          patchPrefs({
            voice: { ...prefs.voice, enabled: !prefs.voice.enabled },
          })
          break
        case 'o':
        case 'O':
          if (!e.shiftKey) return
          e.preventDefault()
          void window.term.dialog.pickFolder().then((dir) => dir && newTab(dir, undefined, true))
          break
        case '=':
        case '+':
          e.preventDefault()
          patchPrefs({ fontSize: Math.min(prefs.fontSize + 1, 24) })
          break
        case '-':
          e.preventDefault()
          patchPrefs({ fontSize: Math.max(prefs.fontSize - 1, 9) })
          break
        default: {
          const n = Number(e.key)
          if (n >= 1 && n <= 9 && list[n - 1]) {
            e.preventDefault()
            setActiveId(list[n - 1]!.id)
          }
        }
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    newTab,
    closeTab,
    reopenTab,
    patchPrefs,
    prefs.theme,
    prefs.fontSize,
    prefs.railHidden,
    prefs.railSide,
    prefs.voiceDockHidden,
    prefs.voice,
  ])

  return (
    <div className={`app rail-${prefs.railSide}${fullscreen ? ' window-fullscreen' : ''}`}>
      {/* The sidebar hidden: a small tab at the window's edge brings it back (also ⌘S and the toolbar). */}
      {prefs.railHidden && <button className={`rail-show ${prefs.railSide}`} title="Show the sidebar  ⌘S" aria-label="Show sidebar" onClick={() => patchPrefs({ railHidden: false })}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d={prefs.railSide === 'right' ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'} /></svg></button>}
      {!prefs.railHidden && (
        <>
          <TabRail
            tabs={tabs}
            filter={filterOpen && (!findOpen || titleHits > 0) ? filter : ''} onFilter={setFilter} filterOpen={filterOpen}
            onRename={(id,name)=>setTabs(prev=>prev.map(t=>t.id===id?{...t,customTitle:name||undefined}:t))}
            onHide={(id,hidden)=>setTabs(prev=>prev.map(t=>t.id===id?{...t,hidden:hidden||undefined}:t))}
            onAuto={(id,kind,on)=>setTabs(prev=>prev.map(t=>t.id===id?{...t,...(kind==='files'?{autoFiles:on}:{autoBrowser:on})}:t))}
            onColor={(id,color)=>setTabs(prev=>prev.map(t=>t.id===id?{...t,color:color||undefined}:t))}
            onShare={id=>setShareFor(id)}
            onReorderGroups={(from,to)=>setTabs(prev=>{const order=[...new Set(prev.map(groupOf))];const a=order.indexOf(from),b=order.indexOf(to);if(a<0||b<0)return prev;order.splice(b,0,...order.splice(a,1));return order.flatMap(key=>prev.filter(t=>groupOf(t)===key))})}
            activeId={terminalVisible ? activeId : null}
            speakingId={speakingId}
            incoming={incoming}
            width={railWidth}
            onSelect={id=>{setActiveId(id);setShowTerminal(true);setBrowserOnly(false);setFilesOnly(false);setCompactPane('terminal')}}
            onFilterClose={()=>{setFilterOpen(false);setFilter('');document.querySelector<HTMLTextAreaElement>('.term-host.active textarea')?.focus()}}
            onClose={closeTab}
            onNew={() => void newTab(tabs.find((t) => t.id === activeId)?.cwd, undefined, true)}
            onNewCloud={() => void newTab(tabs.find((t) => t.id === activeId)?.cwd).then(id => { window.setTimeout(() => window.term.pty.write(id, "claude --cloud ''\x1b[D"), 1200) })}
            onNewIn={() => void window.term.dialog.pickFolder().then((dir) => dir && newTab(dir, undefined, true))}
            onReorder={(from,to)=>{if(!prefs.groupByFolder){reorderTabs(from,to);return}setTabs(prev=>{if(!prev[from]||!prev[to]||groupOf(prev[from])!==groupOf(prev[to]))return prev;const key=groupOf(prev[from]);const slots=prev.map((t,i)=>groupOf(t)===key?i:-1).filter(i=>i>=0);const list=slots.map(i=>prev[i]);list.splice(slots.indexOf(to),0,...list.splice(slots.indexOf(from),1));const next=[...prev];slots.forEach((slot,i)=>next[slot]=list[i]);return next})}}
            grouped={prefs.groupByFolder}
            recent={prefs.railRecent}
            times={prefs.railTimes}
            paused={pausedAt}
            pausedByYou={pausedByYou}
          />

          {/* Lives in the gutter rather than inside the rail: the rail clips its
              own overflow, which would swallow half the grip's hit area. */}
          <div
            className="rail-grip"
            style={prefs.railSide === 'right' ? { right: railWidth + 7 } : { left: railWidth + 7 }}
            onPointerDown={startDrag}
            onDoubleClick={() => {
              setRailWidth(RAIL_DEFAULT)
              patchPrefs({ railWidth: RAIL_DEFAULT })
            }}
            title="Drag to resize · double-click to reset"
          />
        </>
      )}

      <main className="stage">
        {/* The traffic lights are pinned to the window's top-left by macOS, so
            with the rail on the right this strip is what keeps them off the
            terminal. It doubles as the window's drag handle. */}
        <div className="topbar" onContextMenu={event => { event.preventDefault(); setShowToolbar(true) }} onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button,input')) void window.term.window.toggleMaximize() }}>
          {/* Only reserve traffic-light room when they actually land on the
              stage — with the rail visible on the left, it holds them instead. */}
          <span className="topbar-gap" />
          {/* Every icon can sit on either side: drag it onto another icon or into the empty part of a side (or use ⋯). */}
          {(['left', 'right'] as const).map(side => <Fragment key={side}>
            {side === 'right' && <span className="topbar-spacer" />}
            {side === 'right' && <span className="topbar-title centered">{(() => { const tab = tabs.find(t => t.id === activeId); return tab ? tabLabel(tab) : '' })()}</span>}
            <div className={`topbar-side ${side}`} role="group" aria-label={side === 'left' ? 'Toolbar, left' : 'Toolbar, right'}
              onDragOver={event => { if (event.dataTransfer.types.includes('application/x-terminai-tool')) event.preventDefault() }}
              onDrop={event => { const id = event.dataTransfer.getData('application/x-terminai-tool'); if (id) { event.preventDefault(); moveTool(id, side) } }}>
              {prefs.toolbarOrder.filter(id => (side === 'right') === prefs.toolbarRight.includes(id)).map(id => renderTool(id, side))}
            </div>
          </Fragment>)}
          <button className="btn icon no-drag" title="Customize toolbar" aria-label="Customize toolbar" aria-expanded={showToolbar} onClick={() => setShowToolbar(value => !value)}>⋯</button>
        </div>

        <div ref={workspace} className={`workspace ${compactWorkspace ? 'compact-workspace' : ''}${prefs.paneStack && !compactWorkspace ? ' stacked' : ''}`}>
        {showFiles && <div {...paneDrop('files')} className={`files-slot ${!filesVisible ? 'workspace-hidden' : ''}${paneDrag && paneDrag !== 'files' ? ' pane-target' : ''}`} style={{ order: paneOrder.indexOf('files'), width: compactWorkspace || filesOnly ? undefined : filesWidth, flex: compactWorkspace ? undefined : !terminalVisible ? '1 1 auto' : '0 1 auto' }}>{paneGrip('files', 'Files')}{visiblePanes.length > 1 && !compactWorkspace && filesSide === 'right' && <PaneResizeHandle label="Resize files" width={filesWidth} sign={-1} onChange={setFilesWidth} onDrag={setResizingPane} />}<ProjectFilesPane full={filesOnly} onFull={() => setFilesOnly(v => !v)} openRequest={openFileRequest} onDirty={setFilesDirty} side={filesSide} onSide={() => movePane('files', paneOrder[filesSide === 'left' ? paneOrder.length - 1 : 0])} onClose={() => { setShowFiles(false); setFilesOnly(false); setCompactPane('terminal') }} />{visiblePanes.length > 1 && !compactWorkspace && filesSide === 'left' && <PaneResizeHandle label="Resize files" width={filesWidth} sign={1} onChange={setFilesWidth} onDrag={setResizingPane} />}</div>}
        <div {...paneDrop('terminal')} className={`pane ${!terminalVisible ? 'workspace-hidden' : ''}${paneDrag && paneDrag !== 'terminal' ? ' pane-target' : ''}`} style={{ order: paneOrder.indexOf('terminal') }}>
          {paneGrip('terminal', 'the terminal')}
          {tabs.length === 0 && (
            <div className="pane-empty">
              <div>No sessions open</div>
              <button
                className="btn primary"
                style={{ flex: '0 0 auto' }}
                onClick={() => void newTab(undefined, undefined, true)}
              >
                New tab ⌘T
              </button>
            </div>
          )}
          {tabs.map((tab) => (
            <TerminalPane
              key={tab.id}
              ptyId={tab.id}
              active={tab.id === activeId && terminalVisible}
              theme={theme}
              fontSize={prefs.fontSize}
              onTitle={(title) => setTitle(tab.id, title)}
            />
          ))}
          {terminalVisible && activeId && findOpen && <FindBar tabId={activeId} query={filter} onQuery={setFilter}
            titles={titleHits}
            onClose={() => { setFindOpen(false); setFilterOpen(false); setFilter(''); document.querySelector<HTMLTextAreaElement>('.clean-input textarea, .term-host.active textarea')?.focus() }} />}
          {(() => {
            const t = tabs.find(x => x.id === activeId)
            // Clean view reads Claude Code and Codex transcripts; a ZCode tab stays a terminal.
            if (!terminalVisible || !t || !t.agent || t.agent === 'zcode' || t.exited) return null
            // A question or a permission is answered in the terminal: it shows by itself until that is done.
            if (!cleanOn || t.status === 'question') return <button className="clean-switch clean-toggle" title="Only the messages and the answers, in every conversation" onClick={() => void patchPrefs({ cleanView: true })}>Clean view <span className="kbd">⇧⌘E</span></button>
            return <CleanView key={`clean-${t.id}`} tabId={t.id} status={t.status} onTerminal={() => void patchPrefs({ cleanView: false })} />
          })()}
          {/* Bottom right of the terminal: the chat's privacy and the tab's Claude account (the team chat sits in the toolbar). */}
          {terminalVisible && activeId && pausedByYou[activeId] && <div className="guard-banner" role="status"><span className="guard-icon" aria-hidden="true" />
            <span className="guard-text"><strong>Paused by you at {pausedByYou[activeId]}.</strong> Nothing runs in this chat until you resume it; nothing is lost.</span>
            <button className="btn primary" onClick={() => void window.term.pty.pause(activeId, false)}>Resume</button></div>}
          {terminalVisible && activeId && pausedAt[activeId] && guard && <GuardBanner key={`guard-${activeId}`} id={activeId} at={pausedAt[activeId]} others={guard.paused.length - 1} running={guard.running} onState={setGuard} />}
          {terminalVisible && <div className="pane-corner">
            {(() => { const t = tabs.find(x => x.id === activeId); return t && t.agent && t.agent !== 'zcode' && !t.exited ? <PrivacyPill key={`privacy-${activeId}`} tabKey={t.browserKey || t.id} /> : null })()}
            {tabs.some(t => t.id === activeId && t.agent === 'claude' && t.agentAlive && !t.exited) && <AccountMenu key={activeId} ptyId={activeId!} />}
            {prefs.chatButton && <ChatButton open={showChat} unread={chatUnread} onToggle={() => setShowChat(v => !v)} />}
          </div>}
        </div>

        {((showBrowser && prefs.browserBeta) || fullShown) && <div {...paneDrop('browser')} className={`browser-slot ${compactWorkspace && compactPane !== 'browser' ? 'workspace-hidden' : ''}${paneDrag && paneDrag !== 'browser' ? ' pane-target' : ''}`} style={{ order: paneOrder.indexOf('browser'), width: compactWorkspace ? undefined : browserWidth, flex: compactWorkspace ? undefined : !terminalVisible && !filesVisible ? '1 1 auto' : '0 1 auto' }}>{paneGrip('browser', 'the browser')}{visiblePanes.length > 1 && !compactWorkspace && browserSide === 'right' && <PaneResizeHandle label="Resize browser" min={300} max={1100} width={browserWidth} sign={-1} onChange={setBrowserWidth} onDrag={setResizingPane} />}{fullShown ? <FullBrowserPane mode={fullInPane ? 'pane' : fullPopped ? 'popped' : 'opening'} onPopOut={() => void window.term.browser.fullInPane(false)} onBringBack={() => void window.term.browser.openFull()} layoutKey={`${prefs.railSide}-${prefs.railHidden}-${railWidth}-${prefs.voiceDockHidden}-${showFiles}-${paneOrder.join()}-${compactWorkspace}-${compactPane}-${browserOnly}-${showTerminal}-${browserWidth}`} visible={browserVisible && !resizingPane && !showSettings && !showGrid && !showTeam && !showTodos && !showChat && !showToolbar && !(ready && !prefs.seenWelcome)} onClose={() => { setFullClosed(true); setCompactPane('terminal') }} /> : <BrowserPane browserOnly={browserOnly} onToggleOnly={toggleBrowserOnly} layoutKey={`${prefs.railSide}-${prefs.railHidden}-${railWidth}-${prefs.voiceDockHidden}-${showFiles}-${paneOrder.join()}-${compactWorkspace}-${compactPane}-${browserOnly}-${showTerminal}`}  visible={browserVisible && !resizingPane && !showSettings && !showGrid && !showTeam && !showTodos && !showChat && !showToolbar && !(ready && !prefs.seenWelcome)} onClose={() => { setShowBrowser(false); setCompactPane('terminal') }} />}{visiblePanes.length > 1 && !compactWorkspace && browserSide === 'left' && <PaneResizeHandle label="Resize browser" min={300} max={1100} width={browserWidth} sign={1} onChange={setBrowserWidth} onDrag={setResizingPane} />}</div>}
        {!terminalVisible && !browserVisible && !filesVisible && <div className="workspace-empty">Choose Terminal, Browser or Files above to show a pane.</div>}
        </div>

        {prefs.voice.enabled && (
          <VoiceDock
            clips={clips}
            autoplay={prefs.voice.autoplay}
            enabled={prefs.voice.enabled}
            volume={prefs.voice.volume}
            playToken={playToken}
            hidden={prefs.voiceDockHidden}
            onPlayingChange={onPlayingChange}
            onToggleAutoplay={() =>
              patchPrefs({
                voice: { ...prefs.voice, autoplay: !prefs.voice.autoplay },
              })
            }
            onToggleEnabled={() =>
              patchPrefs({
                voice: { ...prefs.voice, enabled: !prefs.voice.enabled },
              })
            }
          />
        )}
      </main>

      {showToolbar && <div className="toolbar-customize-backdrop" onClick={() => setShowToolbar(false)}>
        <section className="toolbar-customize" role="dialog" aria-label="Customize toolbar" onClick={event => event.stopPropagation()}>
          <strong>Customize toolbar</strong><p>Choose the icons to show and the side each sits on. You can also drag any icon to the other side.</p>
          {prefs.toolbarOrder.map(item => <div key={item} className="tb-item"><label><input type="checkbox" checked={!prefs.hiddenToolbarItems.includes(item)} onChange={event => patchPrefs({ hiddenToolbarItems: event.target.checked ? prefs.hiddenToolbarItems.filter(value => value !== item) : [...prefs.hiddenToolbarItems, item] })} />{item === 'terminal' ? 'Code' : item === 'notices' ? 'Notifications' : item === 'macguard' ? 'MacGuard' : item === 'todo' ? 'To-do' : item === 'team' ? 'Sync' : item.charAt(0).toUpperCase() + item.slice(1)}</label>
            <span className="tb-seg">{(['left', 'right'] as const).map(side => <button key={side} className={(side === 'right') === prefs.toolbarRight.includes(item) ? 'on' : ''} onClick={() => moveTool(item, side)}>{side === 'left' ? 'Left' : 'Right'}</button>)}</span></div>)}
          <div><button className="btn" onClick={() => patchPrefs({ hiddenToolbarItems: [], toolbarOrder: DEFAULT_PREFS.toolbarOrder, toolbarRight: DEFAULT_PREFS.toolbarRight })}>Reset</button><button className="btn" onClick={() => setShowToolbar(false)}>Done</button></div>
        </section>
      </div>}

      {/* First run only. Waits for `ready` so it never flashes over an empty
          window before prefs have loaded. */}
      {/* First run only: the terminal works without an account; the tour offers sync and LocalFlow. */}
      {ready && !prefs.seenWelcome && (
        <WelcomeSheet onDismiss={() => patchPrefs({ seenWelcome: true })} onSignIn={() => setShowTeam(true)} />
      )}

      {recovery && (
        <RecoverySheet
          tabs={recovery}
          onResume={() => {
            const list = recovery
            setRecovery(null)
            void restoreTabs(list, new Map()).then(() => setRestored(true))
          }}
          onDiscard={() => {
            setRecovery(null)
            void newTab().then(() => setRestored(true))
          }}
        />
      )}

      {shareFor && (() => {
        const tab = tabs.find((t) => t.id === shareFor)
        return tab ? <ShareSheet name={tab.customTitle || tab.title || tab.cwd.split('/').filter(Boolean).slice(-1)[0] || 'this conversation'} share={tab.share}
          onChange={share => setTabs(prev => prev.map(t => t.id === tab.id ? { ...t, share } : t))}
          onClose={() => { setShareFor(null); document.querySelector<HTMLTextAreaElement>('.term-host.active textarea')?.focus() }} /> : null
      })()}

      {confirmClose && (() => {
        const tab = tabs.find((t) => t.id === confirmClose.id)
        return (
          <CloseSheet
            name={tab?.customTitle || tab?.title || tab?.cwd.split('/').filter(Boolean).slice(-1)[0] || 'this tab'}
            kind={confirmClose.kind}
            onConfirm={() => {
              setConfirmClose(null)
              dropTab(confirmClose.id)
            }}
            onCancel={() => {
              setConfirmClose(null)
              document.querySelector<HTMLTextAreaElement>('.term-host.active textarea')?.focus()
            }}
          />
        )
      })()}

      <Boundary name="Team chat" onClose={() => setShowChat(false)}><TeamChat open={showChat} onClose={() => setShowChat(false)} onUnread={setChatUnread} /></Boundary>
      {showTeam && <Boundary name="Sync" onClose={() => setShowTeam(false)}><WorkspaceSheet activeTab={tabs.find(tab => tab.id === activeId)} tabs={tabs} onClose={() => setShowTeam(false)} onTodos={() => setShowTodos(true)} /></Boundary>}
      {card && !(card.kind === 'todo' && notice) && <div className={`notice-card k-${card.kind}`} role="status">
        <button className="notice-card-main" onClick={() => { const c = card; setCard(null); void window.term.notices.read([c.id]); openNotice(c) }}>
          <strong>{card.kind === 'done' ? `Finished · ${card.title}` : card.title}</strong><span>{card.body}</span></button>
        <button className="notice-card-x" aria-label="Dismiss" onClick={() => setCard(null)}>×</button></div>}
      {notice && !showTodos && <button className={`todo-notice${notice.mention ? ' mention' : ''}`} role="status" onClick={() => { setNotice(null); setShowTodos(true); patchPrefs({ todoActivity: true }) }}>
        <strong>{notice.mention ? 'Tagged' : 'To-do'}</strong>{notice.text}</button>}
      {showTodos && <Boundary name="To-do" onClose={() => setShowTodos(false)}><TodoSheet user={prefs.tasksUser} team={prefs.teamTasks} onUser={tasksUser => patchPrefs({ tasksUser })} onClose={() => setShowTodos(false)} onSync={() => { setShowTodos(false); setShowTeam(true) }}
        prefs={{ hiddenColumns: prefs.todoHiddenColumns, products: prefs.todoProducts, activityOpen: prefs.todoActivity, activitySeen: prefs.todoActivitySeen }}
        onPrefs={patch => patchPrefs(patch)} activity={activity}
        tabs={tabs.map(tab => ({ id: tab.id, key: tab.browserKey || tab.id, label: tabLabel(tab) }))}
        onTab={id => { setActiveId(id); setShowTerminal(true); setBrowserOnly(false); setCompactPane('terminal'); setShowTodos(false) }} /></Boundary>}
      {showSettings && (
        <SettingsSheet
          key={settingsSection}
          initialSection={settingsSection as 'general'}
          activeTab={activeId ?? undefined}
          prefs={prefs}
          onChange={patchPrefs}
          onClose={() => { setShowSettings(false); setSettingsSection('general') }}
          onCustomize={() => void customizeDesign()}
          tabs={tabs.map(t => ({ id: t.id, label: tabLabel(t) }))}
          onCloseTab={id => void closeTab(id)}
          onOpenTab={id => { setActiveId(id); setShowTerminal(true); setShowSettings(false) }}
        />
      )}

      {showGrid && (
        <TabGrid
          tabs={tabs}
          activeId={activeId}
          onSelect={(id) => {
            setActiveId(id)
            setShowTerminal(true); setBrowserOnly(false); setFilesOnly(false); setCompactPane('terminal')
            setShowGrid(false)
          }}
          onClose={closeTab}
          onReorder={reorderTabs}
          onNotes={setNotes}
          onNew={() => void newTab(tabs.find((t) => t.id === activeId)?.cwd, undefined, true)}
          onClose_={() => setShowGrid(false)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
