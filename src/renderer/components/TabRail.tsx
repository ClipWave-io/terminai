import { useRef, useState } from 'react'
import { groupOf, tabLabel, TAB_COLORS, type TabInfo, type TabStatus } from '../../shared/types'
import type { JSX } from 'react'

interface Props {
  filter: string
  /** renderer tab id -> the partner whose agent wrote to it */
  incoming?: Record<string, string>
  filterOpen: boolean
  onFilter: (value: string) => void
  /** Escape in the filter, or Enter once it has picked a session */
  onFilterClose: () => void
  /** an empty name hands the row back to the terminal's own title */
  onRename: (id: string, name: string) => void
  /** tuck a session out of its folder in the rail, or bring it back */
  onHide: (id: string, hidden: boolean) => void
  onColor?: (id: string, color: string) => void
  onAuto?: (id: string, kind: 'files' | 'browser', on: boolean) => void
  /** right-click › Share with…: opens the picker for this conversation */
  onShare?: (id: string) => void
  /** chats paused by hand (right-click › Pause): tab id -> when */
  pausedByYou?: Record<string, string>
  onReorderGroups: (from: string, to: string) => void
  tabs: TabInfo[]
  activeId: string | null
  speakingId: string | null
  width: number
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onNew: () => void
  /** right-click on New tab: a tab with `claude --cloud ''` ready, the cursor between the quotes for the task */
  onNewCloud?: () => void
  /** hide the sidebar (a tab at the window's edge brings it back) */
  onHideRail?: () => void
  onNewIn: () => void
  onReorder: (from: number, to: number) => void
  /** bucket the rows under a heading per group, or per folder for tabs without one */
  grouped: boolean
  /** most recently active conversations first, and folders by their newest one (Settings) */
  recent?: boolean
  /** show under each conversation when it was last active (Settings) */
  times?: boolean
  /** tabs MacGuard paused to keep the Mac from freezing: tab id -> when */
  paused?: Record<string, string>
}

/** Trailing path segment, with $HOME collapsed to ~ the way a prompt would. */
function shortCwd(cwd: string): string {
  const home = '/Users/'
  if (!cwd) return ''
  const parts = cwd.split('/').filter(Boolean)
  if (cwd.startsWith(home) && parts.length <= 2) return '~'
  return parts.slice(-2).join('/')
}

/** When a conversation was last active, short: "now", "5 min ago", "2 h ago", "yesterday 14:30", "Mon 14:30", "3 Nov". */
export function activeAgo(at: number, now = Date.now()): string {
  const m = Math.floor((now - at) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m} min ago`
  if (m < 6 * 60) return `${Math.floor(m / 60)} h ago`
  const d = new Date(at), t = new Date(now), y = new Date(now); y.setDate(t.getDate() - 1)
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === t.toDateString()) return `today ${hm}`
  if (d.toDateString() === y.toDateString()) return `yesterday ${hm}`
  if (now - at < 6 * 86400000) return `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

/** Green: free to use. Yellow: busy. Blue: it stopped and wants you. Accent
 * with a "?": it stopped on a prompt and needs an answer. */
/** Not started: the tab has a Claude Code or Codex conversation but nothing runs yet (since a restart; it starts when opened). */
const asleep = (tab: TabInfo) => !!tab.agent && !tab.agentAlive && !tab.exited && tab.status !== 'working'
function dotClass(tab: TabInfo, speaking: boolean): string {
  if (tab.exited) return 'tab-dot exited'
  if (asleep(tab)) return 'tab-dot asleep'
  if (speaking) return 'tab-dot speaking'
  return `tab-dot ${tab.status}`
}

// The flat rail's "show hidden" switch, kept beside the per-folder ones.
const ALL = '\0all'

// Dragged folder headers carry this; rows check for it so the two drags never
// answer each other's drops.
const GROUP_MIME = 'application/terminai-group'

const DOT_TITLE: Record<TabStatus, string> = {
  ready: 'Idle — nothing running',
  working: 'Working…',
  waiting: 'Waiting on you',
  question: 'Waiting for your answer',
  exited: 'Session ended',
}

export function TabRail({
  tabs, filter, filterOpen, onFilter, onFilterClose, onRename, onHide, onColor, onAuto, onShare, onReorderGroups,
  activeId,
  speakingId,
  incoming = {},
  width,
  onSelect,
  onClose,
  onNew,
  onNewCloud,
  onHideRail,
  onNewIn,
  onReorder,
  grouped,
  recent = false,
  times = false,
  paused = {},
  pausedByYou = {},
}: Props): JSX.Element {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  // Escape unmounts the field, and the blur that can follow must not save what Escape dropped.
  const editDone = useRef(false)
  const startEdit = (tab: TabInfo) => { editDone.current = false; setEditingId(tab.id); setDraftTitle(tabLabel(tab)) }
  const endEdit = (id: string, save: boolean) => { if (editDone.current) return; editDone.current = true; if (save) onRename(id, draftTitle.trim()); setEditingId(null) }
  const [dragGroup, setDragGroup] = useState<string | null>(null)
  const [overGroup, setOverGroup] = useState<string | null>(null)
  const matches = (tab: TabInfo) => !filter || `${tabLabel(tab)} ${tab.cwd} ${tab.group ?? ''}`.toLowerCase().includes(filter.toLowerCase())
  // Folders whose hidden sessions are showing for now; not saved, so they tuck away again on relaunch.
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set())
  const toggleRevealed = (key: string) => setRevealed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next })
  // A search finds hidden sessions too, and a hidden session stopped on a question
  // comes back while it waits: hiding it must not hide that it needs an answer.
  const shown = (tab: TabInfo, key: string) => !tab.hidden || tab.status === 'question' || !!filter || revealed.has(key) || revealed.has(ALL)
  // Several rows picked with ⌘-click (or ⇧-click for a range): right-click › Colour colours them all at once.
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const anchor = useRef<string | null>(null)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  // The dragged row's bucket, read during dragover where state from the same gesture can still be stale.
  const dragKey = useRef<string | null>(null)
  const clearDrag = () => { setDragFrom(null); setDragOver(null); setDragGroup(null); setOverGroup(null); dragKey.current = null }

  // Buckets in first-appearance order, so turning grouping on rearranges as
  // little as possible: the folder you were just in stays near the top.
  const groups: { key: string; name?: string; hidden: number; tabs: { tab: TabInfo; i: number }[] }[] = []
  // Sorted by last activity, the order is the clock's: rows and folders follow it and do not drag.
  const order = tabs.map((tab, i) => ({ tab, i }))
  // A new conversation counts from when it was opened, so it starts at the top.
  if (recent) order.sort((a, b) => (b.tab.activityAt ?? b.tab.createdAt ?? Date.now()) - (a.tab.activityAt ?? a.tab.createdAt ?? Date.now()))
  if (grouped) {
    order.forEach(({ tab, i }) => {
      if (!matches(tab)) return
      const key = groupOf(tab)
      let bucket = groups.find((g) => g.key === key)
      if (!bucket) groups.push(bucket = { key, name: tab.group, hidden: 0, tabs: [] })
      if (tab.hidden && tab.status !== 'question') bucket.hidden++
      if (shown(tab, key)) bucket.tabs.push({ tab, i })
    })
  }
  const hiddenCount = tabs.filter((t) => t.hidden && t.status !== 'question' && matches(t)).length
  const hiddenToggle = (key: string, count: number): JSX.Element | null => count && !filter ? (
    <button className="rail-hidden-toggle" draggable={false} onMouseDown={(e) => e.stopPropagation()} onClick={() => toggleRevealed(key)} title={revealed.has(key) ? 'Tuck the hidden sessions away again' : 'Show the hidden sessions'}>
      {revealed.has(key) ? `Hide ${count}` : `${count} hidden`}
    </button>
  ) : null

  const row = (tab: TabInfo, i: number): JSX.Element => (
    <div
      key={tab.id}
      className={[
        'tab',
        tab.id === activeId ? 'active' : '',
        dragOver === i && dragFrom !== null && dragFrom !== i ? 'dropping' : '',
        dragFrom === i ? 'dragging' : '',
        tab.hidden ? 'is-hidden' : '',
        tab.color && TAB_COLORS[tab.color] ? 'colored' : '',
        picked.has(tab.id) ? 'picked' : '',
        asleep(tab) ? 'is-asleep' : '',
        incoming[tab.id] ? 'incoming' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      // Grouping *is* the order while it is on: a row dragged across
      // folders would snap straight back when the buckets re-form.
      draggable={editingId !== tab.id && !recent}
      onDragStart={(e) => {
        // Chromium refuses to start a drag whose dataTransfer is empty,
        // which is why `draggable` alone did nothing here.
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', String(i))
        dragKey.current = groupOf(tab)
        setDragFrom(i)
      }}
      onDragOver={(e) => {
        // Only a row of this rail lands here: not a folder header, not a file from Finder.
        if (e.dataTransfer.types.includes(GROUP_MIME) || dragKey.current === null) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        // Grouped, a session dropped on another folder's row takes its whole folder there (the rows follow their
        // folder, so moving the row alone would snap straight back).
        if (grouped && dragKey.current !== groupOf(tab)) { setDragOver(null); setOverGroup(groupOf(tab)); return }
        setOverGroup(null); setDragOver(i)
      }}
      onDragEnd={clearDrag}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes(GROUP_MIME)) return
        e.preventDefault()
        // Prefer the payload over React state: selecting the tab on
        // mousedown re-renders mid-drag and can lose it. An empty payload is
        // not row 0.
        const carried = e.dataTransfer.getData('text/plain')
        const from = /^\d+$/.test(carried) ? Number(carried) : dragFrom
        if (grouped && dragKey.current !== null && dragKey.current !== groupOf(tab)) onReorderGroups(dragKey.current, groupOf(tab))
        else if (from !== null && from !== i) onReorder(from, i)
        clearDrag()
      }}
      style={tab.color && TAB_COLORS[tab.color] ? ({ '--tab-color': TAB_COLORS[tab.color] } as React.CSSProperties) : undefined}
      onMouseDown={(e) => {
        if (e.button !== 0) return
        if (e.metaKey) { setPicked(p => { const n = new Set(p); if (n.size === 0 && activeId) n.add(activeId); if (n.has(tab.id)) n.delete(tab.id); else n.add(tab.id); return n }); anchor.current = tab.id; return }
        if (e.shiftKey && (anchor.current || activeId)) {
          const ids = tabs.map(t => t.id), a = ids.indexOf(anchor.current || activeId!), b = ids.indexOf(tab.id)
          if (a >= 0 && b >= 0) { setPicked(new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1))); return }
        }
        if (picked.size) setPicked(new Set())
        anchor.current = tab.id; onSelect(tab.id)
      }}
      onDoubleClick={() => startEdit(tab)}
      onContextMenu={(e) => { e.preventDefault(); void window.term.pty.menu(tab.id, !!tab.hidden, !!tab.cloud).then(action => {
        if (action?.startsWith('cloud-') && tab.cloud) { void window.term.pty.cloudAction(tab.id, action.slice(6) as 'open', tab.cloud.id); return }
        if (action === 'pause' || action === 'resume') void window.term.pty.pause(tab.id, action === 'pause')
        else if (action === 'stop') void window.term.pty.stop(tab.id)
        else if (action === 'wake') void window.term.pty.resume(tab.id)
        else if (action === 'rename') startEdit(tab)
        else if (action === 'share') onShare?.(tab.id)
        else if (action === 'hide') onHide(tab.id, !tab.hidden)
        else if (action?.startsWith('auto:')) { const [, kind, on] = action.split(':'); onAuto?.(tab.id, kind as 'files' | 'browser', on === 'true') }
        else if (action?.startsWith('color:')) { for (const id of picked.has(tab.id) ? [...picked] : [tab.id]) onColor?.(id, action.slice(6)); setPicked(new Set()) }
        else if (action === 'close') onClose(tab.id)
      }) }}
      title={`${tabLabel(tab)}\n${tab.cwd}\nDouble-click to rename`}
    >
      <span
        className={!tab.exited && (paused[tab.id] || pausedByYou[tab.id]) ? 'tab-dot paused' : dotClass(tab, tab.id === speakingId)}
        title={!tab.exited && pausedByYou[tab.id] ? `Paused by you at ${pausedByYou[tab.id]}: right-click › Resume` : !tab.exited && paused[tab.id] ? `Paused by MacGuard at ${paused[tab.id].slice(0, 5)}: open it to resume` : tab.id === speakingId ? 'Speaking its summary' : asleep(tab) ? 'Asleep: not running, using no memory. ▶ (on hover) resumes it; one not stopped by you also starts when you open it.' : DOT_TITLE[tab.status]}
      >{!tab.exited && tab.id !== speakingId && !paused[tab.id] && !pausedByYou[tab.id] && tab.status === 'question' ? '?' : ''}</span>
      <span className="tab-body">
        {editingId===tab.id ? <input className="tab-title-input" aria-label="Session title" autoFocus spellCheck={false} maxLength={100} placeholder={tab.title || 'session'} value={draftTitle} onChange={e=>setDraftTitle(e.target.value)} onFocus={e=>e.target.select()} onMouseDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()} onBlur={()=>endEdit(tab.id,true)} onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter')endEdit(tab.id,true);if(e.key==='Escape')endEdit(tab.id,false)}}/> : <div className={tab.customTitle ? 'tab-title named' : 'tab-title'}>{tab.cloud && <span className="tab-cloud" title={`Cloud session${tab.cloud.title ? `: ${tab.cloud.title}` : ''} · runs on Anthropic's machines. Right-click to open, message or bring it here.`}>☁</span>}<span className="tab-name">{tabLabel(tab)}</span>{incoming[tab.id] && <span className="tab-incoming" title={`${incoming[tab.id]}'s agent wrote to this session`}>{incoming[tab.id]}</span>}</div>}
        {times ? <div className="tab-sub"><span className="tab-cwd">{shortCwd(tab.cwd)}</span><span className="tab-ago" title={`Last active ${new Date(tab.activityAt ?? tab.createdAt).toLocaleString()}`}>{activeAgo(tab.activityAt ?? tab.createdAt)}</span></div>
          : <div className="tab-cwd">{shortCwd(tab.cwd)}</div>}
        {tab.share?.people.length ? <div className="tab-share" title={`Shared with ${tab.share.people.map(p => p.name).join(', ')}${tab.share.companyName ? ` (${tab.share.companyName})` : ''}: only they and their agents read and message it. Right-click › Share with… to change or stop.`}>
          shared with {tab.share.people.map(p => p.name.split(/\s+/)[0]).join(', ')}</div> : null}
      </span>
      {tab.agent && !tab.exited && !tab.cloud && (tab.agentAlive || asleep(tab)) && (
        <button
          className={tab.agentAlive ? 'tab-stop' : 'tab-stop is-stopped'}
          aria-label={tab.agentAlive ? 'Stop session' : 'Resume session'}
          onMouseDown={(e) => { e.stopPropagation(); void (tab.agentAlive ? window.term.pty.stop(tab.id) : window.term.pty.resume(tab.id)) }}
          title={tab.agentAlive ? 'Stop: frees this conversation’s memory. Resume brings it back where it was.' : 'Resume this conversation'}
        >
          {tab.agentAlive
            ? <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" /></svg>
            : <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M5 3.2v9.6L13 8 5 3.2Z" fill="currentColor" /></svg>}
        </button>
      )}
      <button
        className="tab-hide"
        aria-label={tab.hidden ? 'Unhide session' : 'Hide session'}
        onMouseDown={(e) => {
          e.stopPropagation()
          onHide(tab.id, !tab.hidden)
        }}
        title={tab.hidden ? 'Unhide: show it in its folder again' : 'Hide from the sidebar (the session keeps running)'}
      >
        {tab.hidden ? (
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="8" cy="8" r="1.9" fill="currentColor" /></svg>
        ) : (
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M2.5 13.5l11-11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
        )}
      </button>
      <button
        className="tab-close"
        onMouseDown={(e) => {
          e.stopPropagation()
          onClose(tab.id)
        }}
        title="Close tab  ⌘W"
      >
        ×
      </button>
    </div>
  )

  return (
    <aside className="rail" style={{ width, flexBasis: width }}>
      {/* leaves room for the traffic lights and drags the window */}
      <div className="rail-top" />

      {/* Keys stay in the field: the window shortcuts must not fire while typing here. */}
      {filterOpen && <input className="rail-filter no-drag" aria-label="Filter sessions" autoFocus value={filter} onChange={e=>onFilter(e.target.value)} onFocus={e=>e.target.select()} onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape')onFilterClose();if(e.key==='Enter'){const first=tabs.find(matches);if(first)onSelect(first.id);onFilterClose()}}} placeholder="Find session or folder…"/>}
      <div className="rail-scroll">
        {grouped
          // 17/12: a folder whose sessions are all hidden is hidden too; the footer below shows them all again.
          ? groups.filter((g) => g.tabs.length > 0).map((g) => (
              <div key={g.key} className={['rail-group', dragGroup === g.key ? 'dragging' : '', overGroup === g.key && (dragGroup ?? dragKey.current) !== null && (dragGroup ?? dragKey.current) !== g.key ? 'dropping' : ''].filter(Boolean).join(' ')}>
                {/* Only another folder lands on a header, never a single session. */}
                <div className="rail-group-head" title={recent ? g.key : `${g.key}\nDrag to move this folder`} draggable={!recent} onDragStart={e=>{e.stopPropagation();e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(GROUP_MIME,g.key);setDragGroup(g.key)}} onDragOver={e=>{if(!e.dataTransfer.types.includes(GROUP_MIME)&&dragKey.current===null)return;e.preventDefault();e.dataTransfer.dropEffect='move';setOverGroup(g.key)}} onDrop={e=>{if(!e.dataTransfer.types.includes(GROUP_MIME)&&dragKey.current===null)return;e.preventDefault();e.stopPropagation();const from=e.dataTransfer.getData(GROUP_MIME)||dragGroup||dragKey.current;if(from&&from!==g.key)onReorderGroups(from,g.key);clearDrag()}} onDragEnd={clearDrag}>
                  <span className="rail-group-name">{g.name || shortCwd(g.key) || '/'}</span>
                  {hiddenToggle(g.key, g.hidden)}
                </div>
                {g.tabs.map(({ tab, i }) => row(tab, i))}
              </div>
            ))
          : order.map(({ tab, i }) => matches(tab) && shown(tab, ALL) ? row(tab, i) : null)}
        {(grouped ? groups.some((g) => !g.tabs.length) || revealed.has(ALL) : hiddenCount > 0) && !filter && <div className="rail-hidden-footer">{hiddenToggle(ALL, hiddenCount)}</div>}
      </div>

      <div className="rail-actions">
        <button className="btn primary" onClick={onNew} onContextMenu={e => { if (!onNewCloud) return; e.preventDefault(); onNewCloud() }} title={'New tab  ⌘T\nRight-click: new cloud session (runs on Anthropic\'s machines)'}>
          + New tab
        </button>
        {/* Drawn rather than set as a glyph: the folder codepoints render as
            tofu in the UI font, which is how this button ended up as ⌁. */}
        <button className="btn icon" onClick={onNewIn} title="New tab in folder…  ⇧⌘O">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              d="M1.5 12.5v-9a1 1 0 0 1 1-1h3.2a1 1 0 0 1 .7.3l1 1a1 1 0 0 0 .7.3h5.4a1 1 0 0 1 1 1v7.4a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1Z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        {onHideRail && <button className="btn icon rail-hide" onClick={onHideRail} title="Hide the sidebar  ⌘S" aria-label="Hide sidebar">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v14H4ZM9 5v14M15 10l-2 2 2 2" /></svg></button>}
      </div>
    </aside>
  )
}
