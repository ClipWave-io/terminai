import { useAssignedProducts } from '../assignedProducts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WorkLog } from './WorkLog'
import { SharedNotes } from './SharedNotes'
import { createPortal } from 'react-dom'
import type { JSX } from 'react'
import { DEFAULT_LIST, isMemberKey, mentionsOf } from '../../shared/types'
import { normalizeTags, topicsOf } from '../../shared/topics'
import type { Prefs, Task, TaskActivity, TaskInput, TaskList, TaskListPage, TaskScope, TasksUser } from '../../shared/types'
import { TodoHistory, when } from './TodoHistory'
import { TeamFilesPanel } from './TeamChat'
import './todos.css'

type Assignee = Task['assignee']
type Save = (scope: TaskScope, input: TaskInput) => Promise<TaskList | null>
/** A row typed but not saved yet. `after` keeps it, and the task it becomes, under the row where Enter was pressed. */
type Pending = { key: string; scope: TaskScope; section: string; title: string; assignee: Assignee; after: string | null }
type Layout = { pending: Pending[]; placed: Record<string, string>; draft: { section: string; after: string } | null }
type MenuItem = { label: string; checked?: boolean; danger?: boolean; run: () => void; keep?: boolean } | { heading: string } | { input: string; placeholder: string; run: (value: string) => void } | null
/** `up`: where the menu's bottom goes when it does not fit below `y` (the top of the button that opened it). */
type Menu = { x: number; y: number; up?: number; items: MenuItem[]; live?: 'show' | 'products' }
type Row = { kind: 'task'; task: Task } | { kind: 'pending'; pending: Pending } | { kind: 'draft' }
/** One checklist in a column: where its rows are saved and where a row typed into it goes (`page`: the private list). */
type Part = { scope: TaskScope; section: string; assignee: Assignee; label?: string; list: Task[]; placeholder?: string; page?: string }
type Column = { key: string; label: string; parts: Part[]; done: { task: Task; scope: TaskScope }[] }
/** Where a task is at one point of the undo history; null: it does not exist (deleted, or not made yet). */
type Snap = { scope: TaskScope; task: Task } | null
/** One action, undone and redone as a whole: every task it changed, before and after. */
type Step = { id: string; before: Snap; after: Snap }[]
/** ⌘X moves the tasks on ⌘V, ⌘C duplicates them; ids in the order their rows were on screen. */
type Clip = { ids: string[]; mode: 'cut' | 'copy' }
/** Where ⌘V puts the clipboard: after task `after` of `part`, or at its top when null. */
type Spot = { part: Part; after: string | null }
/** A tab of the window, for the link of a task in progress: `key` is its browserKey, which outlives the pty id. */
type TabRef = { id: string; key: string; label: string }

/** Livio is Matteo in the BUILD note; the files keep the id 'livio'. */
const NAME = { livio: 'Matteo', ilai: 'Ilai' } as const
/** Completed tasks shown per column before "Show all". */
const DONE_SHOWN = 5
/** Steps ⌘Z can go back. */
const UNDO_STEPS = 50
const SECOND = 1000, HOUR = 3_600_000
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const rome = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Rome', ...opts })
const clock = (iso: string) => rome(iso, { hour: '2-digit', minute: '2-digit' })
/** A task's place in its list: where it was pasted, otherwise when it was created. */
const rank = (task: Task) => task.order ?? Date.parse(task.createdAt)
// The 39 tasks imported from BUILD share one createdAt: the id breaks the tie and, unlike the title, never changes.
const byOrder = (a: Task, b: Task) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const byDone = (a: Task, b: Task) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
/** The private list a task is shown in: its own, or the first one when it has none (or one that is gone). */
const pageOf = (task: Task, lists: TaskListPage[]) => task.list && lists.some(page => page.id === task.list) ? task.list : DEFAULT_LIST
const rowKey = (row: Row) => row.kind === 'task' ? row.task.id : row.kind === 'pending' ? row.pending.key : 'draft'
function find(list: TaskList | null, id: string): Snap {
  for (const scope of ['shared', 'personal'] as const) { const task = list?.[scope].find(t => t.id === id); if (task) return { scope, task } }
  return null
}
const same = (a: Snap, b: Snap) => {
  const key = (snap: Snap) => JSON.stringify(snap && [snap.scope, Object.entries(snap.task).filter(([, value]) => value !== undefined).sort(([x], [y]) => x < y ? -1 : 1)])
  return key(a) === key(b)
}
const Chevron = () => <svg className="todo-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" /></svg>
const Arrow = ({ back }: { back?: boolean }) => <svg className="todo-arrow" viewBox="0 0 12 12" aria-hidden="true"><path d={back ? 'M7.5 3l-3 3 3 3' : 'M4.5 3l3 3-3 3'} /></svg>
const TabIcon = () => <svg className="todo-tab-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M4.5 6.5l2 1.5-2 1.5M8.5 10h3" /></svg>
/** The private list the sheet showed last, while the app runs. */
let lastPage = DEFAULT_LIST
const Lock = () => <svg className="todo-lock" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7.2" width="9" height="6.3" rx="1.6" /><path d="M5.6 7.2V5.4a2.4 2.4 0 0 1 4.8 0v1.8" /></svg>

/** Their order (see rank), then what was added this session put back under the row where Enter was pressed. */
function arrange(tasks: Task[], layout: Layout, scope: TaskScope, section: string): Row[] {
  const rows: Row[] = tasks.filter(task => !layout.placed[task.id]).map(task => ({ kind: 'task', task }))
  const put = (row: Row, after: string | null) => { const at = after ? rows.findIndex(r => rowKey(r) === after) : -1; rows.splice(at < 0 ? rows.length : at + 1, 0, row) }
  for (const [id, after] of Object.entries(layout.placed)) { const task = tasks.find(t => t.id === id); if (task) put({ kind: 'task', task }, after) }
  for (const pending of layout.pending) if (pending.scope === scope && pending.section === section) put({ kind: 'pending', pending }, pending.after)
  if (layout.draft?.section === section) put({ kind: 'draft' }, layout.draft.after)
  return rows
}

/** A saved pending row becomes task `id` (or, when the save failed, hands its place back): every anchor on it moves. */
function settle(layout: Layout, key: string, id: string | null): Layout {
  const own = layout.pending.find(p => p.key === key), to = id ?? own?.after ?? null
  const swap = (anchor: string | null) => anchor === key ? to : anchor
  const placed: Record<string, string> = {}
  for (const [task, anchor] of Object.entries(layout.placed)) { const next = swap(anchor); if (next) placed[task] = next }
  if (id && own?.after) placed[id] = own.after
  const draftAfter = layout.draft && swap(layout.draft.after)
  return { pending: layout.pending.filter(p => p.key !== key).map(p => ({ ...p, after: swap(p.after) })), placed, draft: layout.draft && draftAfter ? { ...layout.draft, after: draftAfter } : null }
}

/**
 * New orders for `moving` put at index `at` of `rows` (a part as shown, without them), for them and for the
 * neighbours that have to move with them. The gap between two rows is shared out; with no gap left (the tasks
 * imported from BUILD all have one createdAt) the whole part is renumbered a second apart from its first rank,
 * so tasks created later still sort below. Tasks placed this session under a row (`loose`, shown out of their
 * order) are renumbered too, so they stay where they are on screen.
 */
function orders(rows: Task[], moving: Task[], at: number, loose: Set<string>): { task: Task; order: number; moved: boolean }[] {
  const seq = [...rows.slice(0, at), ...moving, ...rows.slice(at)], moved = (i: number) => i >= at && i < at + moving.length
  const span = seq.flatMap((task, i) => moved(i) || loose.has(task.id) ? [i] : [])
  const lo = Math.min(...span), hi = Math.max(...span) + 1, n = hi - lo
  const a = lo > 0 ? rank(seq[lo - 1]) : -Infinity, b = hi < seq.length ? rank(seq[hi]) : Infinity
  if (b - a < n + 1) { const base = Math.min(...seq.map(rank)); return seq.map((task, i) => ({ task, order: base + i * SECOND, moved: moved(i) })) }
  return seq.slice(lo, hi).map((task, i) => ({ task, moved: moved(lo + i), order:
    a === -Infinity ? (b === Infinity ? Date.now() + i * SECOND : b - (n - i) * HOUR) : b === Infinity ? a + (i + 1) * HOUR : a + (b - a) * (i + 1) / (n + 1) }))
}

/**
 * The BUILD note of Apple Notes in three columns: mine, Together and the other one's (all shared, in the
 * build-tasks repo, mirrored on the other Mac); and my private lists, one page each, kept on this Mac only.
 * `tabs` and `onTab`: a task a tab said it started links to that tab.
 */
/** What the sheet keeps in prefs.json on this Mac: hidden columns, the product filter, the Activity panel. */
export type TodoPrefs = { hiddenColumns: string[]; products: string[]; activityOpen: boolean; activitySeen: string }
type TodoPrefsPatch = Partial<Pick<Prefs, 'todoHiddenColumns' | 'todoProducts' | 'todoActivity' | 'todoActivitySeen'>>

/** Tasks or Notes: which one the sheet opens on, for this run of the app. */
let lastView: 'shared' | 'private' | 'notes' | 'log' | 'files' = 'shared'

export function TodoSheet({ user, team = true, onUser, onClose, onSync, tabs, onTab, prefs, onPrefs, activity }: { user: TasksUser | ''; team?: boolean; onUser: (user: TasksUser) => void; onClose: () => void; onSync: () => void; tabs: TabRef[]; onTab: (id: string) => void
  prefs: TodoPrefs; onPrefs: (patch: TodoPrefsPatch) => void; activity: TaskActivity[] }): JSX.Element {
  const [data, setData] = useState<TaskList | null>(null)
  const [allDone, setAllDone] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const [layout, setLayout] = useState<Layout>({ pending: [], placed: {}, draft: null })
  // The shared task whose row asks "Make it private?" (the other one loses sight of it).
  const [confirm, setConfirm] = useState<string | null>(null)
  const [noteFor, setNoteFor] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  // Without the shared page (anyone but Ilai and Matteo), tasks are the private lists.
  const [view, setView] = useState<'shared' | 'private' | 'notes' | 'log' | 'files'>(!team && lastView === 'shared' ? 'private' : lastView)
  const [sel, setSel] = useState<string[]>([])
  const [clip, setClip] = useState<Clip | null>(null)
  /** The tasks the delete question is about. */
  const [ask, setAsk] = useState<string[] | null>(null)
  // An object, so a second "Deleted 3 tasks" restarts the 8 seconds. `undo`: what its Undo does when it is not ⌘Z (a deleted list).
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null)
  const [page, setPage] = useState(lastPage)
  useEffect(() => { lastPage = page }, [page])
  const lastTasks = useRef<'shared' | 'private'>(!team ? 'private' : lastView === 'notes' || lastView === 'log' || lastView === 'files' ? 'shared' : lastView)
  useEffect(() => { lastView = view; if (view === 'shared' || view === 'private') lastTasks.current = view }, [view])
  // A member's Mac learns from the server that it has the shared page: the sheet opened on the private lists goes to it, once.
  const joined = useRef(false)
  useEffect(() => { if (data?.server && !team && !joined.current) { joined.current = true; if (view === 'private') setView('shared') } }, [data?.server])
  /** The page's name being edited in place; the list the delete question is about. */
  const [renaming, setRenaming] = useState(false)
  // "Add description" in the list's menu opens the description under its name.
  const [describe, setDescribe] = useState(false)
  const [askList, setAskList] = useState<TaskListPage | null>(null)
  /** The shared task whose history is open. */
  const [history, setHistory] = useState<Task | null>(null)
  // The topic filter (#seo): a click on a topic chip or the Topics part of the menu; only while the sheet is open.
  const [topic, setTopic] = useState<string | null>(null)
  const seq = useRef(0)
  const sheet = useRef<HTMLElement>(null)
  // What the main process last returned: the undo history reads it between renders.
  const latest = useRef<TaskList | null>(null)
  const undos = useRef<Step[]>([]), redos = useRef<Step[]>([])
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  /** The row ⇧-click selects from, and the column ⌘A selects. */
  const anchor = useRef<string | null>(null), lastCol = useRef<string | null>(null)
  const keys = useRef<(event: KeyboardEvent) => void>(() => {})
  const show = (value: TaskList) => { latest.current = value; setData(value) }
  const focusSheet = () => sheet.current?.focus({ preventScroll: true })

  useEffect(() => {
    sheet.current?.focus()
    let stopped = false
    const refresh = () => void window.term.todos.list().then(value => { if (!stopped) show(value) }).catch(err => setError(errorText(err)))
    refresh()
    // Sent by the main process around every pull and push, including the 3-minute sync.
    const off = window.term.todos.onChanged(refresh)
    return () => { stopped = true; off() }
  }, [])
  // Focus falls back to the page when the row it was in goes away (checked, deleted) or a field is left with Esc: Esc must still close.
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && document.activeElement === document.body) onClose() }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [onClose])
  // Before the rows and the overlay see them: ⌘Z, ⌘X, ⌘V… on the tasks (keys.current says when).
  useEffect(() => {
    const key = (event: KeyboardEvent) => keys.current(event)
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  }, [])
  // Text cut or copied in a field takes the clipboard's place: the next ⌘V pastes that text, not the tasks.
  useEffect(() => {
    const drop = (event: Event) => { if (event.target instanceof Element && event.target.closest('textarea, input')) setClip(null) }
    addEventListener('cut', drop)
    addEventListener('copy', drop)
    return () => { removeEventListener('cut', drop); removeEventListener('copy', drop) }
  }, [])
  // A task deleted elsewhere (the other Mac, through a sync) leaves the selection and the clipboard.
  useEffect(() => {
    if (!data) return
    const live = (id: string) => !!find(data, id)
    setSel(ids => ids.every(live) ? ids : ids.filter(live))
    setClip(c => !c || c.ids.every(live) ? c : c.ids.some(live) ? { ...c, ids: c.ids.filter(live) } : null)
  }, [data])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 8000)
    return () => clearTimeout(timer)
  }, [toast])

  async function act(work: () => Promise<TaskList>): Promise<TaskList | null> {
    setError('')
    try { const value = await work(); show(value); return value } catch (err) { setError(errorText(err)); return null }
  }
  /** One change at a time, so ⌘Z always finds the step of the change made before it. */
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.current.then(work)
    queue.current = run.catch(() => {})
    return run
  }
  /** What `ids` were in `then` and are now, as one step of undo. */
  function remember(then: TaskList | null, ids: string[]): Step | null {
    const step = [...new Set(ids)].flatMap(id => { const before = find(then, id), after = find(latest.current, id); return same(before, after) ? [] : [{ id, before, after }] })
    if (!step.length) return null
    undos.current = [...undos.current, step].slice(-UNDO_STEPS)
    redos.current = []
    setToast(null)
    return step
  }
  const save: Save = (target, input) => serial(async () => {
    const then = latest.current, value = await act(() => window.term.todos.save(target, input))
    if (input.id) remember(then, [input.id])
    return value
  })
  const move = (from: TaskScope, id: string, assignee?: Assignee) => serial(async () => {
    const then = latest.current, ok = !!(await act(() => window.term.todos.move(from, id, assignee)))
    remember(then, [id])
    return ok
  })

  /** Shows the row at once and clears the field, so the next task can be typed while git commits and pushes this one. */
  async function add(target: TaskScope, section: string, assignee: Assignee, title: string, fromDraft: boolean, list?: string) {
    const key = `new-${++seq.current}`, known = new Set((data?.[target] ?? []).map(task => task.id))
    setLayout(l => ({ ...l, pending: [...l.pending, { key, scope: target, section, title, assignee, after: fromDraft ? l.draft?.after ?? null : null }], draft: fromDraft && l.draft ? { ...l.draft, after: key } : l.draft }))
    const made = await serial(async () => {
      const then = latest.current
      try {
        // With the sheet showing one product, a new task belongs to it, so it does not vanish as it is added.
        const product = prefs.products.length === 1 && prefs.products[0] ? { product: prefs.products[0] } : {}
        const value = await window.term.todos.save(target, { title, assignee, ...(list ? { list } : {}), ...product })
        show(value)
        const task = value[target].filter(t => !known.has(t.id) && t.title === title).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
        if (task) remember(then, [task.id])
        return task
      } catch (err) { setError(`Could not add “${title}”: ${errorText(err)}`); return undefined }
    })
    setLayout(l => settle(l, key, made?.id ?? null))
  }

  /** ⌘V: the cut tasks move to `spot` (another column, private ⇄ shared, or up and down their own), copied ones are duplicated there. */
  const paste = ({ part, after }: Spot, given?: Clip) => serial(async () => {
    const then = latest.current, take = given ?? clip
    const movers = (take?.ids ?? []).flatMap(id => { const snap = find(then, id); return snap ? [snap] : [] })
    if (!then || !take || !movers.length) return
    const cut = take.mode === 'cut', away = new Set(cut ? take.ids : [])
    const shown = arrange(open(part.scope === 'personal' ? then.personal.filter(task => pageOf(task, then.lists) === part.page) : then.shared.filter(task => task.assignee === part.assignee)), layout, part.scope, part.section).flatMap(row => row.kind === 'task' ? [row.task] : [])
    const rows = shown.filter(task => !away.has(task.id)), upto = shown.findIndex(task => task.id === after)
    // Pasted next to a task that is itself moving: after the last one before it that stays.
    const at = after === null ? 0 : upto < 0 ? rows.length : shown.slice(0, upto + 1).filter(task => !away.has(task.id)).length
    const loose = new Set(rows.filter(task => layout.placed[task.id]).map(task => task.id))
    const to = part.scope === 'shared' ? part.assignee : null
    const inputs: TaskInput[] = [], moves: { from: TaskScope; id: string; order: number }[] = []
    let next = 0
    for (const { task, order, moved } of orders(rows, movers.map(snap => snap.task), at, loose)) {
      if (!moved) { if (rank(task) !== order) inputs.push({ id: task.id, order }); continue }
      const from = movers[next++]!.scope
      const into = part.scope === 'personal' ? { list: part.page } : {}
      if (!cut) inputs.push({ title: task.title, notes: task.notes, status: task.status, product: task.product, assignee: to, order, ...into })
      else if (from !== part.scope) moves.push({ from, id: task.id, order })
      else inputs.push({ id: task.id, order, ...(part.scope === 'personal' ? pageOf(task, then.lists) === part.page ? {} : into : task.assignee === to ? {} : { assignee: to }) })
    }
    // Their place now comes from their order, not from the row they were typed under.
    setLayout(l => ({ ...l, placed: Object.fromEntries(Object.entries(l.placed).filter(([id]) => !away.has(id) && !loose.has(id))) }))
    let ok = true
    for (const m of moves) ok = ok && !!(await act(() => window.term.todos.move(m.from, m.id, to, m.order, part.page)))
    if (ok && inputs.length) ok = !!(await act(() => window.term.todos.saveMany(part.scope, inputs)))
    const copies = cut ? [] : (latest.current?.[part.scope] ?? []).filter(task => !find(then, task.id) && movers.some(snap => snap.task.title === task.title)).map(task => task.id)
    remember(then, [...moves.map(m => m.id), ...inputs.flatMap(input => input.id ?? []), ...copies])
    if (cut && ok && !given) setClip(null)
    const landed = cut ? movers.map(snap => snap.task.id) : copies
    setSel(landed)
    anchor.current = landed[0] ?? null
  })

  /** The delete question answered: one commit for the shared ones, then "Deleted N tasks · Undo". */
  const deleteTasks = (ids: string[]) => serial(async () => {
    const then = latest.current, gone = ids.flatMap(id => { const snap = find(then, id); return snap ? [snap] : [] })
    for (const scope of ['shared', 'personal'] as const) {
      const some = gone.filter(snap => snap.scope === scope).map(snap => snap.task.id)
      if (some.length && !(await act(() => window.term.todos.removeMany(scope, some)))) break
    }
    const step = remember(then, gone.map(snap => snap.task.id))
    setAsk(null)
    setSel([])
    focusSheet()
    if (step) setToast({ text: `Deleted ${step.length} task${step.length === 1 ? '' : 's'}` })
  })

  /** ⌘Z, and ⇧⌘Z to redo: every task of the last step back where it was, private or shared, with its very same file. */
  const undo = (redo = false) => serial(async () => {
    const step = (redo ? redos : undos).current.pop()
    if (!step) return
    const from = (c: Step[number]) => redo ? c.before : c.after, to = (c: Step[number]) => redo ? c.after : c.before
    // Changed since by someone else (the other Mac, through a sync): going back would throw that away.
    const changed = step.find(c => !same(find(latest.current, c.id), from(c)))
    if (changed) return setError(`Can’t ${redo ? 'redo' : 'undo'}: “${(changed.after ?? changed.before)?.task.title}” changed since.`)
    let ok = true
    // Private ⇄ shared through the move that never leaves a task nowhere, then the exact copies, then away what did not exist.
    for (const c of step) {
      const here = from(c), there = to(c)
      if (ok && here && there && here.scope !== there.scope) ok = !!(await act(() => window.term.todos.move(here.scope, c.id, there.task.assignee)))
    }
    for (const scope of ['shared', 'personal'] as const) {
      const put = step.flatMap(c => { const there = to(c); return there?.scope === scope ? [there.task] : [] })
      const drop = step.flatMap(c => !to(c) && from(c)?.scope === scope ? [c.id] : [])
      if (ok && put.length) ok = !!(await act(() => window.term.todos.restore(scope, put)))
      if (ok && drop.length) ok = !!(await act(() => window.term.todos.removeMany(scope, drop)))
    }
    if (ok) (redo ? undos : redos).current.push(step)
    setToast(null)
    const back = step.flatMap(c => to(c) ? [c.id] : [])
    setSel(back)
    anchor.current = back[0] ?? null
  })

  /** Ids in the order their rows are on screen; ones not on screen are left out. */
  const inOrder = (ids: string[]) => [...document.querySelectorAll<HTMLElement>('.todo-row[data-id]')].map(row => row.dataset.id!).filter(id => ids.includes(id))
  /** ⌘-click adds a row to the selection or takes it out; ⇧-click selects from the last ⌘-clicked row, in its column. */
  function select(id: string, how: 'toggle' | 'range') {
    const col = document.querySelector(`.todo-row[data-id="${id}"]`)?.closest<HTMLElement>('.todo-col')
    const ids = [...(col?.querySelectorAll<HTMLElement>('.todo-row[data-id]') ?? [])].map(row => row.dataset.id!)
    lastCol.current = col?.dataset.col ?? null
    focusSheet()
    if (how === 'range' && anchor.current && ids.includes(anchor.current)) {
      const [first, last] = [ids.indexOf(anchor.current), ids.indexOf(id)].sort((x, y) => x - y)
      return setSel(ids.slice(first, last + 1))
    }
    anchor.current = id
    setSel(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id])
  }

  // Who this person is on the shared page: a partner's column, or a member's u:<id> (from the server, never chosen here).
  const me: string = data?.me || user || 'livio', member = isMemberKey(me)
  const partner: TasksUser = me === 'ilai' ? 'ilai' : 'livio', other: TasksUser = partner === 'livio' ? 'ilai' : 'livio'
  // The shared page: the partners' Macs (prefs), and a member's once it has signed in (the server says so).
  const shareOn = team || !!data?.server
  const members = (data?.members ?? []).filter(m => isMemberKey(m.key))
  const firstName = (name: string) => name.trim().split(/\s+/)[0] || name
  /** A column or an author by name: Ilai, Matteo, Together, Unassigned, else the member's first name. */
  const nameOf = (key: string | null): string => key === null ? 'Unassigned' : key === 'both' ? 'Together' : key === 'ilai' || key === 'livio' ? NAME[key]
    : firstName(members.find(m => m.key === key)?.name ?? '') || 'Someone'
  /** Who loses sight of a task made private, and whose changes the "new" marks are. */
  const others = member ? 'The others' : NAME[other]
  const unseen = data?.unseen ?? []
  // Looking at what changed is what makes the "edited by" mark go.
  function openHistory(task: Task) {
    setHistory(task)
    void window.term.todos.markSeen([task.id]).then(show).catch(err => setError(errorText(err)))
  }
  const label = (assignee: Assignee) => nameOf(assignee)

  function openMenu(task: Task, scope: TaskScope, x: number, y: number, up?: number) {
    // On one of several selected rows the menu is about all of them.
    const group = sel.length > 1 && sel.includes(task.id) ? inOrder(sel) : null
    if (group) return setMenu({ x, y, up, items: [{ heading: `${group.length} tasks` }, { label: 'Cut', run: () => { setClip({ ids: group, mode: 'cut' }); setSel([]) } },
      { label: 'Copy', run: () => setClip({ ids: group, mode: 'copy' }) }, null, { label: `Delete ${group.length} tasks…`, danger: true, run: () => setAsk(group) }] })
    if (!sel.includes(task.id)) setSel([])
    const set = (input: Omit<TaskInput, 'id'>) => () => void save(scope, { id: task.id, ...input })
    const share = (assignee: Assignee) => () => void move('personal', task.id, assignee)
    const items: (MenuItem | false)[] = [
      task.status === 'done' ? { label: 'Reopen', run: set({ status: 'open' }) } : { label: 'Mark done', run: set({ status: 'done' }) },
      task.status !== 'done' && { label: 'In progress', checked: task.status === 'doing', run: set({ status: task.status === 'doing' ? 'open' : 'doing' }) },
      // A private task that goes to another column becomes shared on the way.
      ...(scope === 'personal'
        ? [null, { label: 'Make shared', run: share(me as Assignee) }, { heading: 'Move to' }, ...targets.filter(a => a !== me).map(a => ({ label: label(a), run: share(a) })),
          ...(pages.length > 1 ? [{ heading: 'Move to list' }, ...pages.map(p => ({ label: p.name, checked: pageOf(task, pages) === p.id, run: set({ list: p.id }) }))] : [])]
        : [null, { heading: 'Move to' }, ...targets.map(a => ({ label: label(a), checked: task.assignee === a, run: set({ assignee: a }) })), { label: 'Make private…', run: () => setConfirm(task.id) }]),
      null, { heading: 'Product' }, { input: task.product, placeholder: 'e.g. ManyMotions', run: (product: string) => void save(scope, { id: task.id, product }) },
      { heading: 'Topics' }, { input: (task.tags ?? []).join(' '), placeholder: 'e.g. seo onboarding', run: (tags: string) => { const next = normalizeTags(tags); if (next.join(' ') !== (task.tags ?? []).join(' ')) void save(scope, { id: task.id, tags: next }) } },
      !task.notes && { label: 'Add note', run: () => setNoteFor(task.id) },
      scope === 'shared' && !member && !mentionsOf(`${task.title}\n${task.notes}`).includes(other) && { label: `Tag ${NAME[other]}`, run: set({ notes: `${task.notes}${task.notes ? '\n' : ''}@${NAME[other]}` }) },
      { label: 'Add image…', run: () => void act(() => window.term.todos.pickImages(scope, task.id)) },
      scope === 'shared' && { label: 'History…', run: () => openHistory(task) },
      null, { label: 'Delete…', danger: true, run: () => setAsk([task.id]) },
    ]
    setMenu({ x, y, up, items: items.filter((item): item is MenuItem => item !== false) })
  }

  const sync = data?.sync
  const personal = data?.personal ?? [], shared = data?.shared ?? []
  const pages = data?.lists.length ? data.lists : [{ id: DEFAULT_LIST, name: 'Private' }]
  const open = (list: Task[]) => list.filter(task => task.status !== 'done').sort(byOrder)
  const done = (list: Task[], scope: TaskScope) => list.filter(task => task.status === 'done').map(task => ({ task, scope }))
  // The product filter: only the tasks of the products picked ('' is the ones without a product).
  const assigned = useAssignedProducts()
  // Notes: the product picked in the header, and the products the notes use (for its menu).
  const [notesProduct, setNotesProduct] = useState(''), [notesProducts, setNotesProducts] = useState<string[]>([])
  const products = [...new Set([...assigned, ...[...shared, ...personal].map(task => task.product.trim()).filter(Boolean)])].sort((a, b) => a.localeCompare(b))
  const picked = prefs.products.filter(p => p === '' || products.includes(p))
  // Topics: every task's tags and #hashtags; a topic picked shows only its tasks (on top of the product filter).
  const topics = [...new Set([...shared, ...personal].flatMap(topicsOf))].sort((a, b) => a.localeCompare(b))
  const topicOn = topic && topics.includes(topic) ? topic : null
  const inFilter = (task: Task) => (!picked.length || picked.includes(task.product.trim())) && (!topicOn || topicsOf(task).includes(topicOn))
  const toggleProduct = (product: string) => onPrefs({ todoProducts: picked.includes(product) ? picked.filter(p => p !== product) : [...picked, product] })
  const to = (assignee: Assignee) => shared.filter(task => task.assignee === assignee && inFilter(task))
  /** One person's column: their tasks, a "New task" row, their completed ones. */
  const person = (key: string): Column => ({ key, label: nameOf(key), parts: [{ scope: 'shared', section: key, assignee: key as Assignee, list: open(to(key as Assignee)), placeholder: 'New task' }], done: done(to(key as Assignee), 'shared') })
  const together: Column = { key: 'both', label: 'Together', parts: [
    { scope: 'shared', section: 'both', assignee: 'both', list: open(to('both')), placeholder: 'New task' },
    { scope: 'shared', section: 'none', assignee: null, label: 'Unassigned', list: open(to(null)) },
  ], done: [...done(to('both'), 'shared'), ...done(to(null), 'shared')] }
  // Mine first: a partner's, Together, the other partner's; a member's own, then Ilai, Together, Matteo. Then every other member.
  const columns: Column[] = [...(member ? [person(me), person('ilai'), together, person('livio')] : [person(me), together, person(other)]),
    ...members.filter(m => m.key !== me).map(m => person(m.key))]
  /** Where "Move to" can send a shared task: every column, Unassigned last. */
  const targets: Assignee[] = [...columns.map(col => col.key as Assignee), null]
  // Private notes stay on this Mac, one file per person: the other one never sees them. One list at a time, as a page.
  const at = Math.max(0, pages.findIndex(p => p.id === page)), current = pages[at] ?? { id: DEFAULT_LIST, name: 'Private' }
  const onPage = personal.filter(task => pageOf(task, pages) === current.id && inFilter(task))
  const privateNotes: Column = { key: `private-${current.id}`, label: current.name, parts: [{ scope: 'personal', section: `private-${current.id}`, assignee: null, list: open(onPage), placeholder: 'New private note', page: current.id }], done: done(onPage, 'personal') }
  // Columns tucked away on this Mac ("only my own for now"); one always stays.
  const hidden = columns.filter(col => prefs.hiddenColumns.includes(col.key))
  const visibleColumns = hidden.length === columns.length ? columns.slice(0, 1) : columns.filter(col => !hidden.includes(col))
  const setColumn = (key: string, show: boolean) => onPrefs({ todoHiddenColumns: show ? prefs.hiddenColumns.filter(k => k !== key) : [...new Set([...prefs.hiddenColumns, key])] })
  const shownColumns = view === 'private' ? [privateNotes] : visibleColumns
  const goPage = (to: number) => { if (pages[to]) { setPage(pages[to].id); setRenaming(false); setSel([]) } }
  async function newList() {
    const value = await act(() => window.term.todos.addList('New list'))
    const made = value?.lists[value.lists.length - 1]
    if (made) { setView('private'); setPage(made.id); setRenaming(true) }
  }
  async function renameList(name: string) {
    setRenaming(false)
    if (name.trim() && name.trim() !== current.name) await act(() => window.term.todos.renameList(current.id, name))
    focusSheet()
  }
  /** The delete question answered: the list out of sight, "Deleted list X · Undo" for 8 seconds (main keeps it a day). */
  async function deleteList(gone: TaskListPage) {
    setAskList(null)
    if (!(await act(() => window.term.todos.removeList(gone.id)))) return
    setPage(pages[at - 1]?.id ?? DEFAULT_LIST)
    focusSheet()
    setToast({ text: `Deleted list “${gone.name}”`, undo: () => void act(() => window.term.todos.restoreList(gone.id)).then(value => { if (value) { setToast(null); setView('private'); setPage(gone.id) } }) })
  }
  const listMenu = (event: { currentTarget: HTMLElement }) => pick(event, [{ label: 'Rename', run: () => setRenaming(true) }, { label: current.about ? 'Edit description' : 'Add description', run: () => setDescribe(true) }, { label: 'New list', run: () => void newList() },
    ...(current.id === DEFAULT_LIST ? [] : [null, { label: 'Delete list…', danger: true, run: () => setAskList(current) }])])
  const pick = (event: { currentTarget: HTMLElement }, items: MenuItem[], live?: Menu['live']) => { const b = event.currentTarget.getBoundingClientRect(); setMenu({ x: b.left, y: b.bottom + 4, up: b.top - 4, items, live }) }
  /** The tab working on a task in progress, by the name it has now; a closed tab keeps the name it had. */
  const sessionOf = (task: Task) => {
    const work = data?.working[task.id], tab = work && tabs.find(t => t.key === work.tab)
    return work ? { name: tab?.label || work.name, open: tab ? () => onTab(tab.id) : undefined } : null
  }
  const row = (task: Task, scope: TaskScope, section?: string, lock = false) => <TaskRow key={task.id} task={task} scope={scope} lock={lock} other={others} session={sessionOf(task)}
    fresh={scope === 'shared' && unseen.includes(task.id) ? { by: `${nameOf(task.updatedBy)}${task.updatedVia === 'ai' ? '’s AI' : ''}`, at: task.updatedAt, added: task.createdAt === task.updatedAt } : null} onHistory={() => openHistory(task)}
    tags={{ people: member ? ['Ilai', 'Matteo'] : [NAME[other], NAME[partner]], products }} onDropTask={dropTask}
    product={task.product ? { on: picked.length === 1 && picked[0] === task.product.trim(), toggle: () => onPrefs({ todoProducts: picked.length === 1 && picked[0] === task.product.trim() ? [] : [task.product.trim()] }) } : null} me={me}
    topic={{ on: topicOn, toggle: (t: string) => setTopic(topicOn === t ? null : t) }}
    confirming={confirm === task.id} openNote={noteFor === task.id} selected={sel.includes(task.id)} cut={clip?.mode === 'cut' && clip.ids.includes(task.id)}
    onSave={save} onImage={act} onLeave={onClose} onPrivate={() => move('shared', task.id)} onConfirm={on => setConfirm(on ? task.id : null)} onDelete={() => setAsk([task.id])} onNoteOpened={() => setNoteFor(null)}
    onSelect={how => select(task.id, how)} onMenu={(x, y, up) => openMenu(task, scope, x, y, up)} onEnter={section === undefined ? undefined : () => setLayout(l => ({ ...l, draft: { section, after: task.id } }))} />
  const checklist = ({ scope, section, assignee, list, placeholder, page: into }: Part) => <ul className="todo-check">
    {arrange(list, layout, scope, section).map(item => item.kind === 'task' ? row(item.task, scope, section)
      : item.kind === 'pending' ? <li key={item.pending.key} className="todo-row pending"><span className="todo-circle" /><div className="todo-body"><div className="todo-line"><span className="todo-text">{item.pending.title}</span></div></div></li>
      : <DraftRow key="draft" autoFocus onAdd={title => void add(scope, section, assignee, title, true, into)} onLeave={how => {
          const anchor = layout.draft?.after
          setLayout(l => ({ ...l, draft: null }))
          const text = how === 'backspace' && anchor ? document.querySelector<HTMLTextAreaElement>(`[data-id="${anchor}"] .todo-text`) : null
          if (text) { text.focus(); text.setSelectionRange(text.value.length, text.value.length) }
        }} />)}
    {placeholder && <DraftRow key="new" placeholder={placeholder} onAdd={title => void add(scope, section, assignee, title, false, into)} />}
  </ul>
  // A part with no "New task" row (Unassigned) shows only while it has rows.
  const shown = (part: Part) => !!part.placeholder || !!part.list.length || layout.pending.some(p => p.scope === part.scope && p.section === part.section) || layout.draft?.section === part.section
  /** Newest first, so a task just ticked lands at the top. */
  const completed = (col: Column) => {
    const list = [...col.done].sort((a, b) => byDone(a.task, b.task)), all = allDone[col.key] || list.length <= DONE_SHOWN
    return !!list.length && <section className="todo-done" aria-label={`${col.label} tasks done`}>
      <h4 className="todo-done-head">{col.label} tasks done</h4>
      <ul className="todo-check">{(all ? list : list.slice(0, DONE_SHOWN)).map(({ task, scope }) => row(task, scope))}</ul>
      {list.length > DONE_SHOWN && <button className="todo-show-done" aria-expanded={all} onClick={() => setAllDone(value => ({ ...value, [col.key]: !all }))}>{all ? 'Show fewer' : `Show all (${list.length})`}</button>}
    </section>
  }
  /** Where ⌘V goes from a row: after a task, after the last task above a "New task" row, at the end of the part a completed task belongs to. */
  function spotOf(li: Element | null): Spot | null {
    const col = li?.closest<HTMLElement>('.todo-col'), box = li?.closest<HTMLElement>('.todo-part')
    const parts = shownColumns.find(c => c.key === col?.dataset.col)?.parts ?? []
    if (!li || !col) return null
    if (box) {
      const part = parts.find(p => p.section === box.dataset.part)
      let above: Element | null = li
      while (above && !above.matches('[data-id]')) above = above.previousElementSibling
      return part ? { part, after: above instanceof HTMLElement ? above.dataset.id ?? null : null } : null
    }
    const snap = find(latest.current, li instanceof HTMLElement ? li.dataset.id ?? '' : '')
    const part = snap && parts.find(p => p.scope === snap.scope && (p.scope === 'personal' || p.assignee === snap.task.assignee))
    if (!part) return null
    const last = [...col.querySelectorAll<HTMLElement>(`.todo-part[data-part="${part.section}"] .todo-row[data-id]`)].pop()
    return { part, after: last?.dataset.id ?? null }
  }
  /** A row dragged by its grip onto another: above or below it, in that column (several when it was one of a selection). */
  function dropTask(id: string, target: HTMLElement, below: boolean) {
    const ids = sel.includes(id) ? inOrder(sel) : [id]
    if (ids.includes(target.dataset.id ?? '')) return
    let spot = spotOf(target)
    if (!spot) return
    if (!below && target.closest('.todo-part')) {
      let above = target.previousElementSibling
      while (above && !(above instanceof HTMLElement && above.dataset.id)) above = above.previousElementSibling
      spot = { part: spot.part, after: above instanceof HTMLElement ? above.dataset.id ?? null : null }
    }
    void paste(spot, { ids, mode: 'cut' })
  }
  /** ⌘V in a field pastes the tasks only on a row's title left as it is or an empty "New task" row; once something is typed, the text. */
  function spotIn(field: HTMLElement): Spot | null {
    const li = field.closest<HTMLElement>('.todo-row'), value = field instanceof HTMLTextAreaElement ? field.value : ''
    if (!li || !field.matches('.todo-text')) return null
    if (li.dataset.id ? value !== find(latest.current, li.dataset.id)?.task.title : value) return null
    return spotOf(li)
  }
  /** ⌘A: every open task of the column last clicked or focused, mine when none. */
  function selectColumn() {
    const key = shownColumns.some(c => c.key === lastCol.current) ? lastCol.current : shownColumns[0]?.key
    const ids = [...document.querySelectorAll<HTMLElement>(`.todo-col[data-col="${key}"] .todo-part .todo-row[data-id]`)].map(r => r.dataset.id!)
    setSel(ids)
    anchor.current = ids[0] ?? null
  }
  keys.current = event => {
    // The shared notes are plain text fields: their keys are their own.
    if (event.isComposing || menu || ask || askList || !user || view === 'notes' || view === 'log' || view === 'files') return
    const el = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // The "Make private" question under a row keeps its own keys.
    if (el?.closest('.todo-confirm')) return
    const field = !!el?.matches('textarea, input, select, [contenteditable="true"]'), cmd = event.metaKey && !event.ctrlKey && !event.altKey, k = event.key.toLowerCase()
    const take = (work: () => void) => { event.preventDefault(); event.stopPropagation(); work() }
    if (cmd && k === 'v' && clip) {
      const last = inOrder(sel).pop(), spot = field && el ? spotIn(el) : last ? spotOf(document.querySelector(`.todo-row[data-id="${last}"]`)) : null
      if (spot) take(() => { focusSheet(); void paste(spot) })
      return
    }
    // In a field ⌘Z, ⌘X, ⌘C and ⌘A stay the text's own.
    if (field) return
    if (cmd && k === 'z') take(() => void undo(event.shiftKey))
    else if (cmd && k === 'a') take(selectColumn)
    else if (cmd && (k === 'x' || k === 'c') && sel.length) take(() => { setClip({ ids: inOrder(sel), mode: k === 'x' ? 'cut' : 'copy' }); if (k === 'x') setSel([]) })
    else if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && sel.length) take(() => setAsk(inOrder(sel)))
    else if (event.key === 'Escape' && (sel.length || clip)) take(() => { setSel([]); setClip(null) })
    // The private lists turn like pages.
    else if (view === 'private' && !event.metaKey && !event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) take(() => goPage(at + (event.key === 'ArrowLeft' ? -1 : 1)))
  }
  // Rebuilt on every render while open, so a ticked column or product shows its check at once.
  const showItems = (): MenuItem[] => !shareOn ? [{ heading: 'Lists' }, ...pages.map(p => ({ label: p.name, checked: p.id === current.id, run: () => goPage(pages.indexOf(p)) })), { label: 'New list', run: () => void newList() },
                ...productItems().map(item => item && 'heading' in item ? { heading: 'Products' } : item), ...topicItems()]
    : [{ heading: 'Show' }, { label: 'Shared', checked: view === 'shared', run: () => setView('shared') }, { heading: 'Private, only on this Mac' },
                ...pages.map(p => ({ label: p.name, checked: view === 'private' && p.id === current.id, run: () => { setView('private'); goPage(pages.indexOf(p)) } })), { label: 'New list', run: () => void newList() },
                { heading: 'Shared columns' }, ...columns.map(col => ({ label: col.label, checked: !prefs.hiddenColumns.includes(col.key), keep: true, run: () => { setView('shared'); setColumn(col.key, prefs.hiddenColumns.includes(col.key)) } })),
                // The products in the same menu: one button for everything the page shows.
                ...productItems().map(item => item && 'heading' in item ? { heading: 'Products' } : item), ...topicItems()]
  const topicItems = (): MenuItem[] => !topics.length ? [] : [{ heading: 'Topics' }, { label: 'All topics', checked: !topicOn, run: () => setTopic(null) },
    ...topics.map(t => ({ label: `#${t}`, checked: topicOn === t, run: () => setTopic(topicOn === t ? null : t) }))]
  const productItems = (): MenuItem[] => [{ heading: 'Show products' }, { label: 'All products', checked: !picked.length, run: () => onPrefs({ todoProducts: [] }) },
    ...products.map(product => ({ label: product, checked: picked.includes(product), keep: true, run: () => toggleProduct(product) })),
    { label: 'No product', checked: picked.includes(''), keep: true, run: () => toggleProduct('') }]
  const syncText = !sync ? '' : !sync.enabled ? 'Shared sync is off' : sync.syncing ? 'Syncing…' : sync.error ? 'Sync failed' : sync.lastSync ? `Synced ${clock(sync.lastSync)}` : 'Not synced yet'

  return <div className="workspace-overlay todo-overlay" role="presentation"
    onClick={event => { if (event.target === event.currentTarget) onClose() }}
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose() } }}>
    <section ref={sheet} tabIndex={-1} className="todo-sheet" role="dialog" aria-modal="true" aria-label="To-do"
      onFocus={event => { const col = event.target instanceof Element && event.target.closest<HTMLElement>('.todo-col'); if (col) lastCol.current = col.dataset.col ?? null }}
      // A plain click anywhere (editing a row, an empty spot) drops the selection; ⌘- and ⇧-clicks on rows never get here,
      // and "•••" on a selected row opens the menu for all of them.
      onMouseDown={event => { if (event.button === 0 && sel.length && !(event.target instanceof Element && event.target.closest('.todo-menu, .sheet-backdrop, .todo-toast, .todo-actions'))) setSel([]) }}>
      {/* Everything of the To-do lives in its own header: Tasks | Notes always first, so it never moves. */}
      <header className="todo-head">
        <div className="todo-head-l">
        {user && view === 'notes' && <div className="todo-filters">
          {/* Notes: the same product menu as the tasks, here filtering the notes. */}
          <button className="todo-drop" aria-label="Notes of which product" title="Show the notes of one product or all"
            onClick={event => pick(event, [{ heading: 'Show products' }, { label: 'All products', checked: !notesProduct, run: () => setNotesProduct('') },
              ...[...new Set([...products, ...notesProducts])].sort((a, b) => a.localeCompare(b)).map(p => ({ label: p, checked: notesProduct === p, run: () => setNotesProduct(p) }))])}>
            Shared<span className={`todo-drop-sub${notesProduct ? ' on' : ''}`}>{notesProduct || 'All products'}</span><Chevron /></button>
        </div>}
        {user && view !== 'notes' && view !== 'log' && view !== 'files' && <div className="todo-filters">
          <button className="todo-drop" aria-label={`Showing ${view === 'private' ? current.name : 'shared tasks'}`} title="Shared tasks or one of your private lists"
            onClick={event => pick(event, showItems(), 'show')}>
            {view === 'private' && shareOn && <Lock />}{view === 'private' ? current.name : 'Shared'}
            <span className={`todo-drop-sub${picked.length ? ' on' : ''}`}>{picked.length ? picked.length === 1 ? picked[0] || 'No product' : `${picked[0] || 'No product'} +${picked.length - 1}` : 'All products'}</span><Chevron /></button>
          {view === 'shared' && hidden.length > 0 && <button className="todo-link todo-hidden-cols" title={`Hidden: ${hidden.map(c => c.label).join(', ')}`}
            onClick={() => onPrefs({ todoHiddenColumns: [] })}>{hidden.length} hidden · Show all</button>}
          {topicOn && <button className="todo-tag todo-topic on" title="Show every topic again" onClick={() => setTopic(null)}>#{topicOn} ×</button>}
        </div>}
        </div>
        {user && <span className="todo-seg" role="tablist" aria-label="Tasks or notes">
          <button role="tab" aria-selected={view === 'shared' || view === 'private'} className={view === 'shared' || view === 'private' ? 'on' : ''} onClick={() => setView(lastTasks.current)}>Tasks</button>
          <button role="tab" aria-selected={view === 'notes'} className={view === 'notes' ? 'on' : ''} onClick={() => setView('notes')}>Notes</button>
          <button role="tab" aria-selected={view === 'log'} className={view === 'log' ? 'on' : ''} onClick={() => setView('log')}>Log</button>
          <button role="tab" aria-selected={view === 'files'} className={view === 'files' ? 'on' : ''} onClick={() => setView('files')}>Files</button>
        </span>}
        <div className="todo-head-r">
        {user && shareOn && view !== 'notes' && view !== 'log' && view !== 'files' && <div className="todo-status">
          {view === 'shared' && unseen.length > 0 && <button className="todo-pill" title={`${unseen.length} changed by ${member ? 'the others' : NAME[other]}. Each changed task carries its mark; this clears them all`}
            onClick={() => void act(() => window.term.todos.markSeen(unseen))}>{unseen.length} new · Mark seen</button>}
          <button className={`todo-sync-state${sync?.error ? ' failed' : ''}`} title={sync?.error ? `${sync.error}\nClick to try again.` : 'Sync now'} aria-live="polite"
            disabled={!sync?.enabled || sync.syncing} onClick={() => void act(() => window.term.todos.sync())}>
            <span className="todo-dot" aria-hidden="true" />{syncText}</button>
          {/* A member is who the server says: only the partners pick their column here. */}
          {member ? <span className="todo-you" title="You on the shared page (your Sync account)">{nameOf(me)}</span>
            : <button className="todo-drop" aria-label={`You are ${NAME[user]}`} title="Who you are on this Mac"
            onClick={event => pick(event, [{ heading: 'You are' }, ...(['livio', 'ilai'] as const).map(name => ({ label: NAME[name], checked: user === name, run: () => onUser(name) }))])}>{NAME[user]}<Chevron /></button>}
        </div>}
        {user && shareOn && !member && (() => {
          const fresh = activity.filter(a => a.by !== user && (!prefs.activitySeen || a.at > prefs.activitySeen)).length
          return <button className="todo-head-activity" aria-pressed={prefs.activityOpen} aria-label={fresh ? `Activity, ${fresh} new` : 'Activity'} title="Activity: every edit, yours and theirs (new ones also reach the bell in the top bar)"
            onClick={() => { if (view === 'notes' || view === 'log' || view === 'files') setView(lastTasks.current); onPrefs({ todoActivity: !prefs.activityOpen }) }}>Activity{fresh > 0 ? ` · ${fresh}` : ''}</button>
        })()}
        <button className="todo-icon todo-head-close" aria-label="Close To-do" title="Close  Esc" onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></button>
        </div>
      </header>
      {!user ? <div className="todo-note todo-pick">
        <h1>To-do</h1>
        <p>Who are you on this Mac?</p>
        <div className="todo-who" role="group" aria-label="You are">{(['livio', 'ilai'] as const).map(name => <button key={name} className="btn" onClick={() => onUser(name)}>{NAME[name]}</button>)}</div>
        <p className="todo-muted">Saved on this Mac. It signs every change you make. Shared tasks sync with the other one through the build-tasks repo; private ones stay here.</p>
      </div> : view === 'notes' ? <article className="todo-note" aria-label="Shared notes"><SharedNotes onSync={onSync} product={notesProduct} onProducts={setNotesProducts} known={products} /></article> : view === 'log' ? <article className="todo-note" aria-label="Work log"><WorkLog user={user} team={shareOn} /></article> : view === 'files' ? <article className="todo-note todo-files" aria-label="Team files"><TeamFilesPanel onError={(t: string) => console.warn(t)} /></article> : <article className="todo-note" aria-label="BUILD">
        {error && <p className="todo-error" role="alert">{error}</p>}
        {shareOn && sync?.error && <p className="todo-error" role="alert">{data?.server ? `Shared page: ${sync.error}` : /Failed to connect|Could not resolve|timed out|unable to access/.test(sync.error)
          ? 'Can’t reach GitHub right now, so Matteo’s Mac gets your changes later. Your phone and the website still sync.' : `Shared sync: ${sync.error}`}</p>}
        <div className="todo-main">
        <div className={`todo-cols${view === 'private' || shownColumns.length === 1 ? ' single' : ''}`} style={view === 'shared' && shownColumns.length > 1 ? { gridTemplateColumns: `repeat(${shownColumns.length}, minmax(300px, 1fr))` } : undefined}>
          {shownColumns.map(col => <section key={col.key} className="todo-col" aria-label={col.label} data-col={col.key}>
            {col === privateNotes ? <div className="todo-at private todo-pages" role="group" aria-label="Private lists">
              <button className="todo-icon todo-page-turn" aria-label="Previous list" title="Previous list" disabled={at === 0} onClick={() => goPage(at - 1)}><Arrow back /></button>
              <span title="Only on this Mac"><Lock /></span>
              {renaming ? <ListName name={current.name} onDone={value => void renameList(value)} onCancel={() => { setRenaming(false); focusSheet() }} />
                : <h3 className="todo-page-name" title="Rename" onDoubleClick={() => setRenaming(true)}>{current.name.toUpperCase()}</h3>}
              {pages.length > 1 && <span className="todo-page-count" aria-label={`List ${at + 1} of ${pages.length}`}>{at + 1} / {pages.length}</span>}
              <button className="todo-icon todo-page-turn" aria-label="Next list" title="Next list" disabled={at === pages.length - 1} onClick={() => goPage(at + 1)}><Arrow /></button>
              <span className="todo-page-tools">
                <button className="todo-icon" aria-label="New list" title="New private list" onClick={() => void newList()}>+</button>
                <button className="todo-icon" aria-label="List actions" title="More" onClick={listMenu}>•••</button>
              </span>
            </div>
              : <h3 className={`todo-at ${col.key}`}>{col.label.toUpperCase()}
                  {shownColumns.length > 1 && <button className="todo-icon todo-col-hide" aria-label={`Hide ${col.label}`} title={`Hide ${col.label} on this Mac (Shared ▾ shows it again)`} onClick={() => setColumn(col.key, false)}><EyeOff /></button>}</h3>}
            {col === privateNotes && <ListAbout key={current.id} about={current.about ?? ''} open={describe} onOpened={() => setDescribe(false)}
              onSave={about => void act(() => window.term.todos.describeList(current.id, about)).then(() => focusSheet())} />}
            {col.parts.filter(shown).map(part => <div key={part.section} className="todo-part" data-part={part.section} role="group" aria-label={part.label ?? col.label}>
              {part.label && <h4 className="todo-sub">{part.scope === 'personal' && <Lock />}{part.label}</h4>}
              {checklist(part)}
            </div>)}
            {completed(col)}
          </section>)}
        </div>
        {prefs.activityOpen && !member && <ActivityPanel activity={activity} me={me} seen={prefs.activitySeen} shared={shared}
          onSeen={at => onPrefs({ todoActivitySeen: at })} onClose={() => onPrefs({ todoActivity: false })}
          onOpen={task => openHistory(task)} />}
        </div>
      </article>}
      {menu && <ContextMenu menu={menu.live ? { ...menu, items: menu.live === 'show' ? showItems() : productItems() } : menu} onClose={() => setMenu(null)} />}
      {history && <TodoHistory task={history} onClose={() => { setHistory(null); focusSheet() }} />}
      {ask && <DeleteDialog titles={ask.flatMap(id => find(data, id)?.task.title ?? [])} onCancel={() => { setAsk(null); focusSheet() }} onDelete={() => void deleteTasks(ask)} />}
      {askList && <DeleteDialog heading={`Delete the list “${askList.name}”?`} titles={personal.filter(task => pageOf(task, pages) === askList.id && task.status !== 'done').map(task => task.title)}
        onCancel={() => { setAskList(null); focusSheet() }} onDelete={() => void deleteList(askList)} />}
      {toast && <div className="todo-toast" role="status">{toast.text}<span aria-hidden="true">·</span><button onClick={() => toast.undo ? toast.undo() : void undo()}>Undo</button></div>}
    </section>
  </div>
}

/**
 * `lock`: a private task in a list that mixes both (my completed ones). `other`: who loses a task made private.
 * `confirming`: the row asks "Make it private?"; deleting is asked by the sheet (onDelete).
 */
function TaskRow({ task, scope, lock, other, session, fresh, onHistory, product, topic, me, tags, onDropTask, confirming, openNote, selected, cut, onSave, onImage, onLeave, onPrivate, onConfirm, onDelete, onNoteOpened, onSelect, onMenu, onEnter }: {
  task: Task; scope: TaskScope; lock: boolean; other: string; confirming: boolean; openNote: boolean; selected: boolean; cut: boolean; onSave: Save
  /** The tab of this Mac that started it (`terminai todo start`); `open` goes there, missing when the tab is closed. */
  session: { name: string; open?: () => void } | null
  /** Adding or removing an image, with the sheet's error line. */
  onImage: (work: () => Promise<TaskList>) => Promise<TaskList | null>
  /** Closes the sheet, for an image sent to the Files pane behind it. */
  onLeave: () => void
  /** Changed by the other person since this one last looked: who, when, and whether it is a new task. */
  fresh: { by: string; at: string; added: boolean } | null; onHistory: () => void
  /** The product tag: a click shows only that product's tasks, again shows them all. */
  product: { on: boolean; toggle: () => void } | null; me: string
  /** The topic chips (tags and #hashtags): a click shows only that topic's tasks, again shows them all. */
  topic: { on: string | null; toggle: (topic: string) => void }
  /** What @ offers in the title and the note: the two people, then the products. */
  tags: Tags
  /** This row was dropped on `target` (a row), above or below its middle. */
  onDropTask: (id: string, target: HTMLElement, below: boolean) => void
  onPrivate: () => Promise<boolean>; onConfirm: (on: boolean) => void; onDelete: () => void; onNoteOpened: () => void; onSelect: (how: 'toggle' | 'range') => void
  onMenu: (x: number, y: number, up?: number) => void; onEnter?: () => void
}): JSX.Element {
  const [title, setTitle] = useState(task.title)
  const [notes, setNotes] = useState(task.notes)
  const [noteEditing, setNoteEditing] = useState(false)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dropping, setDropping] = useState(false)
  // A task row dragged by its grip over this one: the line shows above or below it.
  const [landing, setLanding] = useState<'above' | 'below' | null>(null)
  const titleTag = useTagPicker(tags, setTitle), noteTag = useTagPicker(tags, setNotes)
  const editing = useRef(false)
  const cancel = useRef(false)
  const caret = useRef<number | null>(null)
  const text = useRef<HTMLTextAreaElement>(null)
  // A refresh arrives at the start and end of every git job: it must not overwrite what is being typed.
  useEffect(() => { if (!editing.current) setTitle(task.title) }, [task.title])
  // The note on screen is the local copy too, so a note just written stays while git commits and pushes it.
  useEffect(() => { if (!noteEditing) setNotes(task.notes) }, [task.notes])
  useEffect(() => { if (openNote) { caret.current = notes.length; setNoteEditing(true); onNoteOpened() } }, [openNote])

  function commitTitle() {
    if (cancel.current) { cancel.current = false; return }
    const next = title.trim()
    // An empty title is never saved: Backspace on an empty row asks to delete instead.
    if (!next) return setTitle(task.title)
    if (next !== task.title) void onSave(scope, { id: task.id, title: next }).then(ok => { if (!ok) setTitle(task.title) })
  }
  function commitNotes() {
    setNoteEditing(false)
    if (cancel.current) { cancel.current = false; return }
    const next = notes.trim()
    setNotes(next)
    if (next !== task.notes) void onSave(scope, { id: task.id, notes: next }).then(ok => { if (!ok) setNotes(task.notes) })
  }
  async function check() {
    if (task.status === 'done') return void onSave(scope, { id: task.id, status: 'open' })
    setChecking(true)
    await new Promise(resolve => setTimeout(resolve, 280))
    if (!(await onSave(scope, { id: task.id, status: 'done' }))) setChecking(false)
  }
  // A screenshot pasted into the title or the note, or pictures dropped on the row, go under the note.
  const pictures = (files: FileList) => [...files].filter(file => file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name))
  const addPictures = (files: File[]) => { for (const file of files) void onImage(async () => window.term.todos.addImage(scope, task.id, await file.arrayBuffer())) }
  const pasteImages = (event: React.ClipboardEvent) => {
    const files = pictures(event.clipboardData.files)
    if (!files.length) return
    event.preventDefault()
    addPictures(files)
  }
  const status = checking ? 'done' : task.status
  // ⌘-click and ⇧-click select the row: no editing, no tick. ⇧-click inside the text being edited still extends its selection.
  const picking = (event: { button: number; metaKey: boolean; shiftKey: boolean; target: EventTarget }) => event.button === 0 && (event.metaKey || (event.shiftKey && event.target !== document.activeElement))

  return <li className={`todo-row ${task.status}${checking ? ' checking' : ''}${selected ? ' selected' : ''}${cut ? ' cut' : ''}${fresh ? ' fresh' : ''}${dropping ? ' dropping' : ''}${landing ? ` landing-${landing}` : ''}`} data-id={task.id}
    onDragOver={event => {
      if (event.dataTransfer.types.includes(TASK_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; const b = event.currentTarget.getBoundingClientRect(); setLanding(event.clientY > b.top + b.height / 2 ? 'below' : 'above'); return }
      if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropping(true) }
    }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setDropping(false); setLanding(null) } }}
    onDrop={event => {
      setDropping(false); setLanding(null)
      const moved = event.dataTransfer.getData(TASK_MIME)
      if (moved) { event.preventDefault(); const b = event.currentTarget.getBoundingClientRect(); onDropTask(moved, event.currentTarget, event.clientY > b.top + b.height / 2); return }
      const files = pictures(event.dataTransfer.files); if (files.length) { event.preventDefault(); addPictures(files) }
    }}
    onMouseDownCapture={event => { if (picking(event)) { event.preventDefault(); event.stopPropagation(); onSelect(event.shiftKey ? 'range' : 'toggle') } }}
    onClickCapture={event => { if (picking(event)) { event.preventDefault(); event.stopPropagation() } }}
    onContextMenu={event => { event.preventDefault(); onMenu(event.clientX, event.clientY) }}>
    {/* Dragged by this grip only, so text in the row still selects as text. */}
    <span className="todo-grip" draggable aria-hidden="true" title="Drag to move"
      onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(TASK_MIME, task.id); const row = event.currentTarget.closest('li'); if (row) event.dataTransfer.setDragImage(row, 16, 14) }}>
      <svg viewBox="0 0 8 14" aria-hidden="true"><circle cx="2" cy="2" r="1.2" /><circle cx="6" cy="2" r="1.2" /><circle cx="2" cy="7" r="1.2" /><circle cx="6" cy="7" r="1.2" /><circle cx="2" cy="12" r="1.2" /><circle cx="6" cy="12" r="1.2" /></svg>
    </span>
    <button className={`todo-circle ${status}`} aria-label={task.status === 'done' ? 'Reopen' : 'Mark done'} title={task.status === 'done' ? 'Reopen' : task.status === 'doing' ? 'In progress · mark done' : 'Mark done'} onClick={() => void check()}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.8 10.4l2.8 2.8 5.6-6" /></svg>
    </button>
    <div className="todo-body">
      <div className="todo-line" onMouseDown={event => { if (event.button === 0 && event.target === event.currentTarget) { event.preventDefault(); const el = text.current!; el.focus(); el.setSelectionRange(el.value.length, el.value.length) } }}>
        <textarea ref={text} className="todo-text" rows={1} value={title} maxLength={300} aria-label="Task" spellCheck={false}
          onFocus={() => { editing.current = true }}
          onChange={event => { setTitle(event.target.value.replace(/\n/g, ' ')); titleTag.look(event.currentTarget) }}
          onPaste={pasteImages}
          onBlur={() => { editing.current = false; titleTag.close(); commitTitle() }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (titleTag.key(event)) return
            if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); onEnter?.() }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel.current = true; setTitle(task.title); event.currentTarget.blur() }
            else if (event.key === 'Backspace' && !title) { event.preventDefault(); onDelete() }
          }} />
        {titleTag.list}
        {task.request && <RequestTag task={task} me={me} />}
        {task.status === 'doing' && <span className="todo-tag doing">in progress</span>}
        {session && <button className="todo-tag todo-session" disabled={!session.open} title={session.open ? 'Go to the tab working on it' : 'That tab is closed'} onClick={session.open}><TabIcon />{session.name}</button>}
        {task.product && product && <button className={`todo-tag todo-product${product.on ? ' on' : ''}`} title={product.on ? 'Show every product again' : `Show only ${task.product}`} onClick={product.toggle}>{task.product}</button>}
        {topicsOf(task).map(t => <button key={t} className={`todo-tag todo-topic${topic.on === t ? ' on' : ''}`} title={topic.on === t ? 'Show every topic again' : `Show only #${t}`} onClick={() => topic.toggle(t)}>#{t}</button>)}
        {lock && <span className="todo-tag" title="Private" aria-label="Private"><Lock /></span>}
        {fresh && <button className="todo-tag todo-fresh" title="See what changed" onClick={onHistory}>{fresh.added ? 'new' : 'edited'} by {fresh.by} · {when(fresh.at)}</button>}
      </div>
      {noteEditing
        ? <textarea className="todo-notes" value={notes} maxLength={20000} aria-label="Note" placeholder="Note" spellCheck={false}
            ref={el => { if (el && caret.current !== null) { el.focus(); el.setSelectionRange(caret.current, caret.current); caret.current = null } }}
            onChange={event => { setNotes(event.target.value); noteTag.look(event.currentTarget) }} onBlur={() => { noteTag.close(); commitNotes() }} onPaste={pasteImages}
            onKeyDown={event => {
              if (noteTag.key(event)) return
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel.current = true; setNotes(task.notes); event.currentTarget.blur() }
              else if (event.key === 'Enter' && event.metaKey) { event.preventDefault(); event.currentTarget.blur() }
            }} />
        : notes && <div className="todo-note-text" role="button" tabIndex={0} aria-label="Edit note"
            onMouseDown={event => { const range = document.caretRangeFromPoint(event.clientX, event.clientY); caret.current = range && event.currentTarget.contains(range.startContainer) ? offsetIn(event.currentTarget, range.startContainer, range.startOffset) : notes.length; event.preventDefault(); setNoteEditing(true) }}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); caret.current = notes.length; setNoteEditing(true) } }}>{withMentions(notes, me, tags.products)}</div>}
      {noteEditing && noteTag.list}
      {!!task.images?.length && <div className="todo-images">
        {task.images.map(name => <TaskImage key={name} scope={scope} id={task.id} name={name} onLeave={onLeave} onRemove={() => void onImage(() => window.term.todos.removeImage(scope, task.id, name))} />)}
      </div>}
      {confirming && <div className="todo-confirm" role="group" aria-label="Confirm make private"
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onConfirm(false) } }}>
        Make it private? {other} will no longer see it.
        <button className="primary" autoFocus disabled={busy} onClick={async () => { setBusy(true); if (await onPrivate()) onConfirm(false); else setBusy(false) }}>Make private</button>
        <button onClick={() => onConfirm(false)}>Keep shared</button>
      </div>}
    </div>
    <span className="todo-actions">
      <button className="todo-icon" aria-label="Task actions" title="More" onClick={event => { const b = event.currentTarget.getBoundingClientRect(); onMenu(b.right - 200, b.bottom + 4, b.top - 4) }}>•••</button>
    </span>
  </li>
}

/** A picture under a task's note: a click shows it whole over the sheet, × takes it off the task. */
function TaskImage({ scope, id, name, onRemove, onLeave }: { scope: TaskScope; id: string; name: string; onRemove: () => void; onLeave: () => void }): JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  const [full, setFull] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.term.todos.imageThumb(scope, id, name).then(url => { if (live) setSrc(url) }, () => { if (live) setSrc('') })
    return () => { live = false }
  }, [scope, id, name])
  const view = () => { setFull(''); void window.term.todos.imageFull(scope, id, name).then(setFull, () => setFull(null)) }
  const close = () => setFull(null)
  return <span className="todo-image">
    {src ? <button className="todo-image-open" title="View" onClick={view}><img src={src} alt="" /></button>
      : <span className="todo-image-missing">{src === '' ? 'Not synced yet' : ''}</span>}
    <button className="todo-image-remove" aria-label="Remove image" title="Remove image" onClick={onRemove}>×</button>
    {full !== null && createPortal(<div className="todo-lightbox" role="dialog" aria-modal="true" aria-label="Image" tabIndex={-1} ref={el => el?.focus()}
      onMouseDown={event => { if (event.target === event.currentTarget) close() }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
      {full ? <img src={full} alt="" /> : <span className="todo-muted">Loading…</span>}
      <div className="todo-lightbox-bar">
        <button className="btn" onClick={() => void window.term.todos.showImage(scope, id, name).then(() => { close(); onLeave() }, () => {})}>Open in the Files pane</button>
        <button className="btn primary" autoFocus onClick={close}>Close</button>
      </div>
    </div>, document.body)}
  </span>
}

/** The empty line at the end of a section, or the one Enter opens under a row. Enter adds and keeps typing. */
function DraftRow({ placeholder = '', autoFocus, onAdd, onLeave }: { placeholder?: string; autoFocus?: boolean; onAdd: (title: string) => void; onLeave?: (how: 'blur' | 'empty' | 'escape' | 'backspace') => void }): JSX.Element {
  const [title, setTitle] = useState('')
  const cancel = useRef(false)
  const submit = () => { const next = title.trim(); if (next) { onAdd(next); setTitle('') } return !!next }
  const leave = (el: HTMLTextAreaElement, how: 'empty' | 'escape' | 'backspace') => { cancel.current = true; el.blur(); onLeave?.(how) }
  return <li className="todo-row draft">
    <span className="todo-circle" aria-hidden="true" />
    <div className="todo-body"><div className="todo-line">
      <textarea className="todo-text" rows={1} value={title} maxLength={300} placeholder={placeholder} aria-label={placeholder || 'New task'} autoFocus={autoFocus} spellCheck={false}
        onChange={event => setTitle(event.target.value.replace(/\n/g, ' '))}
        onBlur={() => { if (cancel.current) { cancel.current = false; return } submit(); onLeave?.('blur') }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') { event.preventDefault(); if (!submit() && onLeave) leave(event.currentTarget, 'empty') }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setTitle(''); leave(event.currentTarget, 'escape') }
          else if (event.key === 'Backspace' && !title && onLeave) { event.preventDefault(); leave(event.currentTarget, 'backspace') }
        }} />
    </div></div>
  </li>
}

/** Deleting, asked in the app and never with window.confirm: Delete has the focus (Enter), Esc or Cancel keeps the tasks. */
function DeleteDialog({ heading: asked, titles, onCancel, onDelete }: { heading?: string; titles: string[]; onCancel: () => void; onDelete: () => void }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const heading = asked ?? (titles.length === 1 ? 'Delete this task?' : `Delete ${titles.length} tasks?`)
  return <div className="sheet-backdrop todo-ask" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onCancel() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel() } }}>
    <div className="sheet" role="alertdialog" aria-modal="true" aria-label={heading}>
      <h2>{heading}</h2>
      <ul className="todo-ask-list">
        {titles.slice(0, 5).map((title, i) => <li key={i}>{title}</li>)}
        {titles.length > 5 && <li className="more">and {titles.length - 5} more</li>}
      </ul>
      <div className="recovery-actions">
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn danger" autoFocus disabled={busy} onClick={() => { setBusy(true); onDelete() }}>Delete</button>
      </div>
    </div>
  </div>
}

type Tags = { people: string[]; products: string[] }
type TagPick = { at: number; query: string; index: number; field: HTMLTextAreaElement }
/**
 * @ in a title or a note: a list of the people and the products, narrowed as you type, picked with the arrows and
 * Return or Tab (or a click). Esc closes the list and leaves what was typed.
 */
function useTagPicker(tags: Tags, setText: (value: string) => void) {
  const [pick, setPick] = useState<TagPick | null>(null)
  const items = !pick ? [] : [...tags.people.map(name => ({ name, person: true })), ...tags.products.map(name => ({ name, person: false }))]
    .filter(item => item.name.toLowerCase().startsWith(pick.query.toLowerCase()) || (pick.query.length > 1 && item.name.toLowerCase().includes(pick.query.toLowerCase())))
    .slice(0, 8)
  const look = (field: HTMLTextAreaElement) => {
    const before = field.value.slice(0, field.selectionStart ?? field.value.length)
    const m = /(?:^|[\s(])@([\w.-]{0,30})$/.exec(before)
    setPick(m ? { at: before.length - m[1].length - 1, query: m[1], index: 0, field } : null)
  }
  const choose = (name: string) => {
    if (!pick) return
    const { field, at } = pick, end = field.selectionStart ?? field.value.length
    const value = `${field.value.slice(0, at)}@${name} ${field.value.slice(end)}`
    setText(value)
    setPick(null)
    requestAnimationFrame(() => { field.focus(); field.setSelectionRange(at + name.length + 2, at + name.length + 2) })
  }
  /** true when the key was the list's. */
  const key = (event: React.KeyboardEvent): boolean => {
    if (!pick || !items.length) return false
    const step = (d: number) => setPick({ ...pick, index: (pick.index + d + items.length) % items.length })
    if (event.key === 'ArrowDown') step(1)
    else if (event.key === 'ArrowUp') step(-1)
    else if (event.key === 'Enter' || event.key === 'Tab') choose(items[Math.min(pick.index, items.length - 1)].name)
    else if (event.key === 'Escape') setPick(null)
    else return false
    event.preventDefault(); event.stopPropagation()
    return true
  }
  const list = pick && items.length ? <ul className="todo-tag-picker" role="listbox" aria-label="Tag">
    {items.map((item, i) => <li key={item.name} role="option" aria-selected={i === pick.index}
      // mousedown, so the field does not blur (and save) before the pick lands.
      onMouseDown={event => { event.preventDefault(); choose(item.name) }}>
      <span className={item.person ? 'person' : 'product'}>@{item.name}</span><span className="kind">{item.person ? 'person' : 'project'}</span>
    </li>)}
  </ul> : null
  return { look, key, list, close: () => setPick(null) }
}

/** Right click or "•••" on a row. Not a native menu: Esc and a click outside close it, the arrows move through it. */
const EyeOff = () => <svg className="todo-eye" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z" /><path d="M2.5 13.5l11-11" /></svg>
const TASK_MIME = 'application/x-terminai-task'
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A note with its tags marked: @Matteo / @Ilai (this person's stronger) and @<product> in the products' blue. */
function withMentions(text: string, me: string, products: string[] = []): (string | JSX.Element)[] {
  const out: (string | JSX.Element)[] = []
  // Longest first, so "@ManyMotions.org" is not read as "@ManyMotions".
  const names = ['matteo', 'livio', 'ilai', ...[...products].sort((a, b) => b.length - a.length).map(escape)]
  const tag = new RegExp(`(^|[^\\w@])(@(?:${names.join('|')}))(?![\\w.-]*\\w)`, 'gi')
  let last = 0
  for (const m of text.matchAll(tag)) {
    const at = m.index! + m[1].length, person = mentionsOf(m[2])
    out.push(text.slice(last, at))
    out.push(<span key={at} className={person.length ? `todo-mention${(person as string[]).includes(me) ? ' me' : ''}` : 'todo-mention product'}>{m[2]}</span>)
    last = at + m[2].length
  }
  out.push(text.slice(last))
  return out
}
/** Where a click lands in the note's text, counting the characters of the spans before it. */
function offsetIn(root: Node, node: Node, offset: number): number {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let n = 0
  for (let t = walk.nextNode(); t; t = walk.nextNode()) { if (t === node) return n + offset; n += t.textContent?.length ?? 0 }
  return n
}

const WHO_FILTERS = [['all', 'All'], ['ilai', 'Ilai'], ['livio', 'Matteo'], ['ai', 'AI'], ['tagged', 'Tagged me']] as const
/**
 * Every change to the shared tasks, both people's and their agents', newest first. Beside the columns;
 * the bell in the top bar opens and closes it and counts the other one's changes it has not shown yet.
 */
function ActivityPanel({ activity, me, seen, shared, onSeen, onClose, onOpen }: { activity: TaskActivity[]; me: string; seen: string; shared: Task[]
  onSeen: (at: string) => void; onClose: () => void; onOpen: (task: Task) => void }): JSX.Element {
  const [who, setWho] = useState<(typeof WHO_FILTERS)[number][0]>('all')
  // What was new when the panel opened keeps its mark while it is open; the bell clears at once.
  const [since] = useState(seen)
  const newest = activity[0]?.at ?? ''
  useEffect(() => { if (newest && newest > seen) onSeen(newest) }, [newest])
  const byId = new Map(shared.map(task => [task.id, task]))
  const tagged = (a: TaskActivity) => a.by !== me && a.ids.some(id => { const task = byId.get(id); return !!task && (mentionsOf(`${task.title}\n${task.notes}`) as string[]).includes(me) })
  const shown = activity.filter(a => who === 'all' || (who === 'ai' ? a.ai : who === 'tagged' ? tagged(a) : a.by === who))
  return <aside className="todo-activity" aria-label="Activity">
    <div className="todo-activity-head">
      <h3>Activity</h3>
      <button className="todo-icon" aria-label="Close activity" title="Hide the activity (the bell shows it again)" onClick={onClose}>×</button>
    </div>
    <div className="todo-activity-filters" role="group" aria-label="Whose changes">
      {WHO_FILTERS.map(([key, label]) => <button key={key} aria-pressed={who === key} onClick={() => setWho(key)}>{label}</button>)}
    </div>
    <ol className="todo-activity-list">
      {shown.map(a => {
        const task = a.ids.map(id => byId.get(id)).find(Boolean)
        const fresh = a.by !== me && (!since || a.at > since)
        return <li key={a.hash} className={`${fresh ? 'fresh' : ''}${tagged(a) ? ' tagged' : ''}`}>
          <button disabled={!task} title={task ? 'See the change, before and after' : 'That task was deleted'} onClick={() => task && onOpen(task)}>
            <span className={`todo-activity-who ${a.by}`}>{NAME[a.by as TasksUser] ?? a.by}{a.ai && <span className="todo-activity-ai">AI</span>}</span>
            <span className="todo-activity-msg">{a.message}</span>
            <span className="todo-activity-when">{when(a.at)}</span>
          </button>
        </li>
      })}
      {!shown.length && <li className="todo-muted todo-activity-empty">{activity.length ? 'Nothing here with this filter.' : 'No shared changes yet.'}</li>}
    </ol>
    <p className="todo-muted todo-activity-foot">Shared tasks only: private lists keep no history.</p>
  </aside>
}

function ContextMenu({ menu, onClose }: { menu: Menu; onClose: () => void }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: menu.x, top: menu.y })
  useLayoutEffect(() => {
    const b = box.current!.getBoundingClientRect()
    // Flipped above rather than pushed up, so it never lands under the pointer that opened it.
    setPos({ left: Math.max(8, Math.min(menu.x, innerWidth - b.width - 8)), top: menu.y + b.height <= innerHeight - 8 ? menu.y : Math.max(8, (menu.up ?? menu.y) - b.height) })
    box.current!.querySelector<HTMLElement>('button, input')?.focus()
  }, [menu.x, menu.y, menu.up])
  useEffect(() => {
    const down = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) onClose() }
    addEventListener('mousedown', down, true)
    return () => removeEventListener('mousedown', down, true)
  }, [onClose])
  return <div ref={box} className="todo-menu" role="menu" style={pos} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const items = [...box.current!.querySelectorAll<HTMLElement>('button, input')], at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
  }}>
    {menu.items.map((item, i) => !item ? <hr key={i} />
      : 'heading' in item ? <div key={i} className="todo-menu-head">{item.heading}</div>
      : 'input' in item ? <MenuInput key={i} value={item.input} placeholder={item.placeholder} onDone={value => { onClose(); item.run(value) }} />
      : <button key={i} role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked} className={item.danger ? 'danger' : ''} onClick={() => { if (!item.keep) onClose(); item.run() }}>{item.label}</button>)}
  </div>
}

/** What a private list is for, under its name: the sessions read it to know which list "here" is. A click edits it; Enter keeps it, Esc puts it back. */
function ListAbout({ about, open, onOpened, onSave }: { about: string; open: boolean; onOpened: () => void; onSave: (about: string) => void }): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(about)
  // As in ListName: Enter and Esc answer at once, not through the blur that follows.
  const settled = useRef(false)
  useEffect(() => { if (!editing) setText(about) }, [about])
  useEffect(() => { if (open) { onOpened(); settled.current = false; setText(about); setEditing(true) } }, [open])
  const finish = (keep: boolean) => {
    if (settled.current) return
    settled.current = true
    setEditing(false)
    if (keep && text.trim() !== about) onSave(text.trim()); else setText(about)
  }
  return editing
    ? <textarea className="todo-list-about editing" aria-label="What this list is for" value={text} maxLength={500} spellCheck={false} placeholder="What is this list for? A project, a client, a folder…"
        ref={el => { if (el && !settled.current && document.activeElement !== el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) } }}
        onChange={event => setText(event.target.value)} onBlur={() => finish(true)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); finish(true) }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false) }
        }} />
    : <button className={`todo-list-about${about ? '' : ' empty'}`} title="What this list is for: sessions read it" onClick={() => { settled.current = false; setEditing(true) }}>{about || 'What is this list for? Add a description'}</button>
}

/** A private list's name, edited in place: Enter or a click elsewhere keeps it, Esc puts the old one back. */
function ListName({ name, onDone, onCancel }: { name: string; onDone: (name: string) => void; onCancel: () => void }): JSX.Element {
  const [text, setText] = useState(name)
  // Enter and Esc answer at once, not through the blur that follows (a window without the focus sends none).
  const settled = useRef(false)
  return <input className="todo-page-input" aria-label="List name" value={text} maxLength={60} spellCheck={false} ref={el => { if (el && !settled.current && document.activeElement !== el) { el.focus(); el.select() } }}
    onChange={event => setText(event.target.value)} onBlur={() => { if (!settled.current) { settled.current = true; onDone(text) } }}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); settled.current = true; onDone(text) }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); settled.current = true; onCancel() }
    }} />
}

function MenuInput({ value, placeholder, onDone }: { value: string; placeholder: string; onDone: (value: string) => void }): JSX.Element {
  const [text, setText] = useState(value)
  return <input className="todo-menu-input" aria-label="Product" placeholder={placeholder} value={text} maxLength={100} spellCheck={false}
    onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onDone(text) } }} />
}

/** A request between the partners: to you it offers Accept / Decline (with a message); yours shows how it was answered. */
function RequestTag({ task, me }: { task: Task; me: unknown }): JSX.Element {
  const r = task.request!, from = r.from === 'livio' ? 'Matteo' : 'Ilai', mine = r.from === me
  const [replying, setReplying] = useState(false), [text, setText] = useState('')
  const answer = (ok: boolean) => void window.term.todos.answer(task.id, ok, text).then(() => { setReplying(false); setText('') })
  if (r.status !== 'pending') return <span className={`todo-tag todo-req ${r.status}`} title={r.reply ? `“${r.reply}”` : undefined}>
    {mine ? `${r.status === 'accepted' ? 'Accepted' : 'Declined'} by ${task.assignee === 'livio' ? 'Matteo' : 'Ilai'}` : `${r.status === 'accepted' ? 'You accepted' : 'You declined'}`}{r.reply ? ' · with a message' : ''}</span>
  if (mine) return <span className={`todo-tag todo-req${r.urgent ? ' urgent' : ''}`}>Asked {task.assignee === 'livio' ? 'Matteo' : 'Ilai'}{r.urgent ? ' · urgent' : ''} · waiting</span>
  return <span className={`todo-req-ask${r.urgent ? ' urgent' : ''}`}>
    <b>{r.urgent ? 'Urgent · ' : ''}{from} asks</b>
    {replying ? <><input autoFocus placeholder="Message (optional)" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') answer(true); if (e.key === 'Escape') setReplying(false) }} />
      <button onClick={() => answer(true)}>Accept</button><button onClick={() => answer(false)}>Decline</button></>
      : <><button onClick={() => answer(true)}>Accept</button><button onClick={() => setReplying(true)}>Reply…</button><button className="no" onClick={() => answer(false)}>Decline</button></>}
  </span>
}
