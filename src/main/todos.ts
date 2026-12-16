import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Task, TaskActivity, TaskInput, TaskList, TaskListPage, TaskMember, TaskScope, TasksChange, TasksSync, TasksUser, TaskVersion, TaskWorking } from '../shared/types'
import { DEFAULT_LIST, isMemberKey, isMine, mentionsOf } from '../shared/types'
import { MAX_TAGS, normalizeTag, normalizeTags } from '../shared/topics'

/**
 * The To-do sheet's data. Personal tasks are one JSON file per user in userData and never leave the Mac.
 * Shared tasks live in a clone of the build-tasks repo (one file per task, see its README) that
 * this module pulls, commits and pushes by itself, with the user's own git and credential helper.
 * Sessions read the same files through `terminai todo`; nothing else writes them.
 * Everyone else in the workspace (a member: no repo, no partner column) has the shared page through the server only:
 * `serverOnly`. Their Mac keeps the server's copy in todos-server/tasks, the same one-file-per-task layout, so the
 * sheet and `terminai todo` read it the same way; each edit goes to the server at once and a sync takes it all back.
 */
export const DEFAULT_TASKS_REMOTE = 'https://github.com/ClipWave-io/build-tasks.git'

const STATUSES = ['open', 'doing', 'done']
const ASSIGNEES = ['livio', 'ilai', 'both']
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)
// An image is named after its content, so the same screenshot pasted twice is one file.
const validImage = (name: unknown): name is string => typeof name === 'string' && /^[0-9a-f]{12}\.(png|jpg)$/.test(name)
const MAX_IMAGES = 12, MAX_IMAGE_BYTES = 8 * 1024 * 1024
const NAME = { livio: 'Matteo', ilai: 'Ilai', both: 'Together' } as const

/** ISO time with the Europe/Rome offset, e.g. 2026-10-20T16:21:03.120+02:00. */
export function romeIso(date = new Date()): string {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date).map(p => [p.type, p.value]))
  const ms = date.getUTCMilliseconds()
  const offset = Math.round((Date.UTC(+part.year, +part.month - 1, +part.day, +part.hour, +part.minute, +part.second, ms) - date.getTime()) / 60000)
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}.${pad(ms, 3)}${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
}

/** execFile, never a shell. No prompts: a missing credential fails instead of hanging the sync. */
function git(cwd: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile('git', args, { cwd, timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } }, (err, stdout, stderr) => {
    if (!err) return resolve(stdout)
    const lines = String(stderr || err.message).split('\n').map(line => line.trim()).filter(Boolean)
    reject(new Error(lines.find(line => /^(fatal|error):/.test(line)) ?? lines.pop() ?? 'git failed'))
  }))
}

/** The shared page's copy on the TerminAI server, read and edited by the iPhone app and the website. */
export interface TasksServer {
  /** null when this Mac is not signed in to Sync. `user`: this person's key on the shared page. `me` and `members` come from the server. */
  load(user: string): Promise<{ workspace: string; tasks: Task[]; deleted: { id: string; deletedAt: string; by?: string | null }[]; me?: string; members?: TaskMember[] } | null>
  put(workspace: string, task: Task): Promise<void>
  remove(workspace: string, id: string): Promise<void>
}

/**
 * `user`: whose private lists these are on this Mac. `key`: who they are on the shared page when that is not `user`
 * (a member's `u:<id>`). `serverOnly`: the shared page through the server, never git (a member's Mac).
 */
export function createTodos(dir: string, opts: { remote: string; user: () => TasksUser | ''; key?: () => string; serverOnly?: () => boolean; changed: () => void; notify?: (change: TasksChange) => void; listsChanged?: () => void; server?: TasksServer }) {
  // Before private tasks were per user they were one file per Mac (todos-personal.json).
  const legacyFile = join(dir, 'todos-personal.json')
  const personalFile = (user: TasksUser) => join(dir, `todos-personal-${user}.json`)
  const clone = join(dir, 'build-tasks')
  const serverOnly = () => !!opts.server && !!opts.serverOnly?.()
  // A member's copy of the server's shared page: never inside build-tasks, which a clone needs empty.
  const root = () => serverOnly() ? join(dir, 'todos-server') : clone
  const tasksDir = () => join(root(), 'tasks')
  /** A task's images: beside it in the repo when shared (so they sync), in userData when private. */
  const imagesDir = (scope: TaskScope, id: string) => scope === 'shared' ? join(root(), 'images', id) : join(dir, 'todo-images', id)
  // Images of a deleted task wait here, so Undo can put them back; a day later they go.
  const trashDir = (scope: TaskScope, id: string) => join(dir, 'todo-images-trash', `${scope}-${id}`)
  function trash(scope: TaskScope, id: string): boolean {
    const from = imagesDir(scope, id)
    if (!existsSync(from)) return false
    rmSync(trashDir(scope, id), { recursive: true, force: true })
    mkdirSync(dirname(trashDir(scope, id)), { recursive: true })
    renameSync(from, trashDir(scope, id))
    return true
  }
  function untrash(scope: TaskScope, id: string): boolean {
    if (!existsSync(trashDir(scope, id)) || existsSync(imagesDir(scope, id))) return false
    mkdirSync(dirname(imagesDir(scope, id)), { recursive: true })
    renameSync(trashDir(scope, id), imagesDir(scope, id))
    return true
  }
  try {
    const root = join(dir, 'todo-images-trash')
    for (const name of readdirSync(root)) if (Date.now() - statSync(join(root, name)).mtimeMs > 86400_000) rmSync(join(root, name), { recursive: true, force: true })
  } catch {}
  const NO_REPO = 'No shared repository is set for this build.'
  const status: TasksSync = { enabled: Boolean(opts.remote), syncing: false, lastSync: null, error: opts.remote ? null : NO_REPO }
  // A member's Mac has no repository: its shared page is on as soon as it goes through the server.
  const syncState = (): TasksSync => serverOnly() ? { ...status, enabled: true, error: status.error === NO_REPO ? null : status.error } : { ...status }

  // ---- who is who on the shared page -----------------------------------------
  /** Everyone in the workspace, as the server last listed them (a partner's mirror or a member's sync keeps it): their columns. */
  const membersFile = join(dir, 'todos-members.json')
  function readMembers(): TaskMember[] {
    try { const v = JSON.parse(readFileSync(membersFile, 'utf8')); return Array.isArray(v) ? v.filter(m => m && typeof m.key === 'string' && typeof m.name === 'string') : [] } catch { return [] }
  }
  function keepMembers(members: unknown): void {
    if (!Array.isArray(members)) return
    const next = members.filter(m => m && typeof m.key === 'string' && typeof m.name === 'string' && (ASSIGNEES.includes(m.key) || isMemberKey(m.key)))
      .map(({ key, name, products }) => ({ key, name: String(name).slice(0, 100), products: Array.isArray(products) ? products.filter((p: unknown) => typeof p === 'string') : null }))
    if (JSON.stringify(next) === JSON.stringify(readMembers())) return
    writeList(membersFile, next)
    // The sessions' map of the To-do names the member columns.
    opts.listsChanged?.()
  }
  const firstName = (name: string) => name.trim().split(/\s+/)[0] || name
  /** How the sheet and the notices name a column or an author: Matteo, Ilai, Together, else a member's first name. */
  const nameOf = (key: string | null | undefined): string => key && key in NAME ? NAME[key as keyof typeof NAME] : firstName(readMembers().find(m => m.key === key)?.name ?? '') || 'a member'
  /** Who this person is on the shared page: their partner column, or on a member's Mac their `u:<id>`. */
  const me = (): string => {
    const user = opts.user()
    return !user ? '' : serverOnly() ? opts.key?.() ?? '' : user
  }
  /** A column a shared task can be in: the partners', Together, Unassigned, or a member's own. */
  const validAssignee = (a: unknown) => a === null || ASSIGNEES.includes(a as string) || (isMemberKey(a) && readMembers().some(m => m.key === a))

  function readList(file: string): Task[] {
    try { const list = JSON.parse(readFileSync(file, 'utf8')); return Array.isArray(list) ? list : [] } catch { return [] }
  }
  function writeList(file: string, list: unknown): void {
    // Write-then-rename, as store.ts does for prefs.
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
  }
  /** The old per-Mac file, split once: each task goes to whoever created it, the rest to the current user. */
  function migrate(user: TasksUser): void {
    if (!existsSync(legacyFile)) return
    const old = readList(legacyFile)
    for (const owner of ['livio', 'ilai'] as const) {
      const moving = old.filter(task => (task?.createdBy === 'livio' || task?.createdBy === 'ilai' ? task.createdBy : user) === owner)
      if (!moving.length) continue
      const have = readList(personalFile(owner)), ids = new Set(have.map(task => task.id))
      writeList(personalFile(owner), [...have, ...moving.filter(task => !ids.has(task.id))])
    }
    renameSync(legacyFile, `${legacyFile}.migrated`)
  }
  function readPersonal(user: TasksUser): Task[] {
    migrate(user)
    return readList(personalFile(user))
  }
  const writePersonal = (user: TasksUser, list: Task[]) => writeList(personalFile(user), list)

  // ---- private lists ------------------------------------------------------
  /** Per person: the private lists in their order, the default one included once it has been renamed. A deleted list stays a day, for Undo. */
  type Page = TaskListPage & { deletedAt?: string }
  const listsFile = (user: TasksUser) => join(dir, `todos-lists-${user}.json`)
  function readLists(user: TasksUser): Page[] {
    let pages: Page[] = []
    try { const value = JSON.parse(readFileSync(listsFile(user), 'utf8')); if (Array.isArray(value)) pages = value.filter(page => validId(page?.id) && typeof page.name === 'string') } catch {}
    return pages.some(page => page.id === DEFAULT_LIST) ? pages : [{ id: DEFAULT_LIST, name: 'Private' }, ...pages]
  }
  const liveList = (user: TasksUser, id: string) => readLists(user).some(page => page.id === id && !page.deletedAt)
  const listName = (name: unknown) => {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) throw Error('A list needs a name of up to 60 characters.')
    return name.trim()
  }
  /** A private list by the name the sheet shows: the whole name, "private" for the first list, else a part found in one name only. */
  function pageNamed(user: TasksUser, name: unknown): Page {
    const pages = readLists(user).filter(page => !page.deletedAt), q = String(name ?? '').trim().toLowerCase()
    const found = [pages.filter(p => p.name.toLowerCase() === q), q === 'private' ? pages.filter(p => p.id === DEFAULT_LIST) : [], q ? pages.filter(p => p.name.toLowerCase().includes(q)) : []].find(f => f.length) ?? []
    if (!found.length) throw Error(`No page “${String(name ?? '')}”. Shared: matteo, together, ilai, unassigned. Private lists: ${pages.map(p => `“${p.name}”`).join(', ')}.`)
    if (found.length > 1) throw Error(`“${String(name)}” is in more than one list name: ${found.map(p => `“${p.name}”`).join(', ')}. Give the whole name.`)
    return found[0]
  }
  /** Changes a list (name, description, there or not) and tells the sessions' instructions, which carry the map of the lists. */
  function changeLists(user: TasksUser, pages: Page[]): TaskList {
    writeList(listsFile(user), pages)
    opts.listsChanged?.()
    return list()
  }
  // A list deleted more than a day ago goes for good, with its tasks and their images.
  for (const user of ['livio', 'ilai'] as const) {
    const pages = readLists(user), gone = new Set(pages.filter(page => page.deletedAt && Date.now() - Date.parse(page.deletedAt) > 86400_000).map(page => page.id))
    if (!gone.size) continue
    const tasks = readList(personalFile(user)), staying = tasks.filter(task => !task.list || !gone.has(task.list))
    for (const task of tasks) if (!staying.includes(task)) rmSync(imagesDir('personal', task.id), { recursive: true, force: true })
    writeList(personalFile(user), staying)
    writeList(listsFile(user), pages.filter(page => !gone.has(page.id)))
  }

  // ---- tasks in progress in a tab ---------------------------------------------
  /** Per person on this Mac: the tab that said it started each task. Never in the repo: the other one sees only the status. */
  const workingFile = (user: TasksUser) => join(dir, `todos-working-${user}.json`)
  function readWorking(user: TasksUser): Record<string, TaskWorking> {
    try { const value = JSON.parse(readFileSync(workingFile(user), 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {} } catch { return {} }
  }
  function readTask(file: string): Task | undefined {
    try { const task = JSON.parse(readFileSync(file, 'utf8')); return task && typeof task === 'object' ? task : undefined } catch { return undefined }
  }
  function readShared(): Task[] {
    let names: string[] = []
    try { names = readdirSync(tasksDir()).filter(name => name.endsWith('.json')) } catch { return [] }
    return names.flatMap(name => readTask(join(tasksDir(), name)) ?? [])
  }
  // ---- what the other one changed --------------------------------------------
  /** Per person on this Mac: the updatedAt of each shared task as they last saw it. */
  const seenFile = (user: string) => join(dir, `todos-seen-${user.replace(':', '-')}.json`)
  function readSeen(user: string): Record<string, string> | null {
    try { const seen = JSON.parse(readFileSync(seenFile(user), 'utf8')); return seen && typeof seen === 'object' ? seen : null } catch { return null }
  }
  function writeSeen(user: string, seen: Record<string, string>): void {
    const tmp = `${seenFile(user)}.tmp`
    writeFileSync(tmp, JSON.stringify(seen, null, 2) + '\n', 'utf8')
    renameSync(tmp, seenFile(user))
  }
  /** Shared tasks the other person added or changed since this person last looked. The first look, once the repo is cloned, takes everything as seen. */
  // The first copy of the shared page is here: the cloned repo, or a member's first answer from the server.
  const primed = () => existsSync(serverOnly() ? join(root(), 'state.json') : join(clone, '.git'))
  function unseen(user: string, shared: Task[]): string[] {
    let seen = readSeen(user)
    if (!seen) {
      if (!primed()) return []
      seen = Object.fromEntries(shared.map(task => [task.id, task.updatedAt]))
      writeSeen(user, seen)
    }
    return shared.filter(task => task.updatedBy !== user && seen![task.id] !== task.updatedAt).map(task => task.id)
  }

  const list = (): TaskList => {
    const user = opts.user(), shared = readShared(), people = { me: me(), members: readMembers(), server: serverOnly() }
    if (!user) return { personal: [], shared, sync: syncState(), unseen: [], lists: [], working: {}, ...people }
    const pages = readLists(user), gone = new Set(pages.filter(page => page.deletedAt).map(page => page.id))
    const personal = readPersonal(user).filter(task => !task.list || !gone.has(task.list))
    // A task ticked or reopened since (in the menu, or by the other one) is no longer the tab's.
    const doing = new Set([...shared, ...personal].filter(task => task.status === 'doing').map(task => task.id))
    return {
      personal, shared, sync: syncState(), unseen: people.me ? unseen(people.me, shared) : [], ...people,
      lists: pages.filter(page => !page.deletedAt).map(({ id, name, about }) => ({ id, name, ...(about ? { about } : {}) })),
      working: Object.fromEntries(Object.entries(readWorking(user)).filter(([id]) => doing.has(id))),
    }
  }

  function who(): TasksUser {
    const user = opts.user()
    if (!user) throw Error('Choose who you are first.')
    return user
  }
  /** Rejects bad input before any file or git work, so it never shows up as a sync error. */
  function check(input: TaskInput): void {
    if (input.id !== undefined && !validId(input.id)) throw Error('Invalid task id')
    for (const [field, max] of [['title', 300], ['notes', 20000], ['product', 100]] as const) {
      const value = input[field]
      if (value !== undefined && (typeof value !== 'string' || value.length > max)) throw Error(`Invalid ${field}`)
    }
    if ((input.id === undefined || input.title !== undefined) && !input.title?.trim()) throw Error('A task needs a title.')
    if (input.status !== undefined && !STATUSES.includes(input.status)) throw Error('Invalid status')
    if (input.assignee !== undefined && !validAssignee(input.assignee)) throw Error('Invalid assignee')
    if (input.order !== undefined && !Number.isFinite(input.order)) throw Error('Invalid order')
    if (input.tags !== undefined && (!Array.isArray(input.tags) || input.tags.length > MAX_TAGS * 2 || !input.tags.every(tag => normalizeTag(tag)))) throw Error('Invalid tags: words of letters, digits, - and _, up to 32 characters each.')
    if (input.list !== undefined && !validId(input.list)) throw Error('Invalid list')
    const r = input.request
    if (r !== undefined && (!r || typeof r !== 'object' || !['ilai', 'livio'].includes(r.from) || !['pending', 'accepted', 'declined'].includes(r.status) || (r.reply !== undefined && (typeof r.reply !== 'string' || r.reply.length > 2000)))) throw Error('Invalid request')
  }
  /** The fields of a task in the order the files have them; `order` only when it is set. */
  const clean = ({ id, title, notes, images, status, assignee, product, tags, order, list, request, createdAt, createdBy, updatedAt, updatedBy, updatedVia }: Task): Task =>
    ({ id, title, notes, ...(images?.length ? { images } : {}), status, assignee, product, ...(normalizeTags(tags).length ? { tags: normalizeTags(tags) } : {}), ...(request ? { request } : {}), ...(order === undefined ? {} : { order }), ...(list && list !== DEFAULT_LIST ? { list } : {}), createdAt, createdBy, updatedAt, updatedBy, ...(updatedVia === 'ai' ? { updatedVia } : {}) })
  /** `via`: 'ai' when an agent in a tab made the change (`terminai todo`), so both people can tell it from their own. */
  function build(input: TaskInput, old: Task | undefined, user: string, via?: 'ai'): Task {
    const now = romeIso()
    // Moving a task up or down its list is not an edit: in a conflict, a change to its content on the other Mac still wins.
    const kept = old && Object.entries(input).every(([field, value]) => field === 'id' || field === 'order' || value === undefined) ? old : undefined
    return clean({
      id: old?.id ?? randomUUID(),
      title: input.title?.trim() ?? old?.title ?? '',
      notes: input.notes?.trim() ?? old?.notes ?? '',
      images: old?.images,
      status: input.status ?? old?.status ?? 'open',
      assignee: input.assignee === undefined ? old?.assignee ?? null : input.assignee,
      product: input.product?.trim() ?? old?.product ?? '',
      tags: input.tags === undefined ? old?.tags : normalizeTags(input.tags),
      order: input.order ?? old?.order,
      list: input.list ?? old?.list,
      request: input.request ?? old?.request,
      createdAt: old?.createdAt ?? now, createdBy: old?.createdBy ?? user, updatedAt: kept?.updatedAt ?? now, updatedBy: kept?.updatedBy ?? user,
      updatedVia: kept ? kept.updatedVia : via,
    })
  }
  /** The verb in the commit message, e.g. "livio: done Fix login". */
  function verb(old: Task | undefined, next: Task): string {
    if (!old) return 'add'
    if (old.status !== next.status) return next.status === 'done' ? 'done' : next.status === 'doing' ? 'start' : 'reopen'
    if (old.assignee !== next.assignee) return `assign to ${next.assignee ?? 'nobody'}`
    if (old.order !== next.order && old.title === next.title && old.notes === next.notes && old.product === next.product) return 'reorder'
    return 'edit'
  }
  /** "Fix login", or "Fix login, Deploy, Call Ilai and 2 more" when a commit carries several tasks. */
  const titles = (tasks: Task[]) => tasks.slice(0, 3).map(task => task.title).join(', ') + (tasks.length > 3 ? ` and ${tasks.length - 3} more` : '')

  // ---- git ----------------------------------------------------------------
  let chain: Promise<unknown> = Promise.resolve()
  /** One git job at a time: the 3-minute sync and the user's edits must never overlap. */
  function job(work: () => Promise<void>): Promise<void> {
    const run = chain.then(async () => {
      status.syncing = true
      opts.changed()
      try {
        await work()
        status.error = null
        status.lastSync = romeIso()
      } catch (err) {
        status.error = err instanceof Error ? err.message : String(err)
        throw err
      } finally {
        status.syncing = false
        opts.changed()
      }
    })
    chain = run.catch(() => {})
    return run
  }
  const rebasing = () => existsSync(join(clone, '.git', 'rebase-merge')) || existsSync(join(clone, '.git', 'rebase-apply'))
  const show = (spec: string) => git(clone, 'show', spec).catch(() => null)
  const stamp = (json: string | null) => { try { return Date.parse(JSON.parse(json!).updatedAt) || 0 } catch { return 0 } }
  const titleOf = (json: string) => { try { return String(JSON.parse(json).title) } catch { return 'task' } }

  async function ready(): Promise<boolean> {
    if (!opts.remote) throw Error(status.error ?? NO_REPO)
    if (!existsSync(join(clone, '.git'))) {
      await git(dir, 'clone', '-q', opts.remote, clone)
      return true
    }
    if (rebasing()) await git(clone, 'rebase', '--abort')
    // A change written but never committed (the app quit in between) would block every pull.
    if ((await git(clone, 'status', '--porcelain')).trim()) {
      await git(clone, 'add', '-A')
      await git(clone, 'commit', '-q', '-m', `${who()}: save unsynced changes`)
    }
    return false
  }

  /**
   * pull --rebase. When both sides changed the same task, the copy with the newer updatedAt wins
   * and the other stays in history: the local commit is replayed as it was, then the remote copy
   * goes back on top in a commit of its own if it was the newer one. An edit beats a delete.
   */
  async function pullRebase(): Promise<void> {
    try {
      await git(clone, 'pull', '-q', '--rebase')
      return
    } catch (err) {
      if (!rebasing()) throw err
    }
    const upstream = new Map<string, string | null>()
    try {
      while (rebasing()) {
        const paths = (await git(clone, 'diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean)
        if (!paths.length) throw Error('git stopped the rebase without a conflict')
        for (const path of paths) {
          // Mid-rebase, stage 2 is the remote side and stage 3 the local commit being replayed.
          if (!upstream.has(path)) upstream.set(path, await show(`:2:${path}`))
          const local = await show(`:3:${path}`)
          if (local === null) await git(clone, 'rm', '-q', '--', path)
          else {
            writeFileSync(join(clone, path), local)
            await git(clone, 'add', '--', path)
          }
        }
        await git(clone, 'rebase', '--continue').catch(err => { if (!rebasing()) throw err })
      }
    } catch (err) {
      await git(clone, 'rebase', '--abort').catch(() => {})
      throw err
    }
    const kept: string[] = []
    for (const [path, theirs] of upstream) {
      if (theirs === null) continue
      let mine: string | null = null
      try { mine = readFileSync(join(clone, path), 'utf8') } catch { /* deleted here */ }
      if (mine !== null && stamp(mine) >= stamp(theirs)) continue
      mkdirSync(dirname(join(clone, path)), { recursive: true })
      writeFileSync(join(clone, path), theirs)
      await git(clone, 'add', '--', path)
      kept.push(titleOf(theirs))
    }
    if (kept.length) await git(clone, 'commit', '-q', '-m', `${who()}: keep newer ${kept.join(', ')}`)
  }

  async function push(): Promise<void> {
    try {
      await git(clone, 'push', '-q', 'origin', 'HEAD')
    } catch {
      // Rejected because the other Mac pushed first: take its commits, then try once more.
      await pullRebase()
      await git(clone, 'push', '-q', 'origin', 'HEAD')
    }
  }

  /** Write task files, commit and push them. Once committed the change is safe: a failed push is retried by the next sync. */
  async function change(write: () => { paths: string[]; message: string } | null): Promise<void> {
    if (serverOnly()) return send(write)
    let committed = false
    await job(async () => {
      await ready()
      const done = write()
      if (!done) return
      await git(clone, 'add', '-A', '--', ...done.paths)
      // Nothing to commit when the files already say this (a task put back where it was).
      if (!(await git(clone, 'status', '--porcelain', '--', ...done.paths)).trim()) return
      await git(clone, 'commit', '-q', '-m', done.message)
      committed = true
      await push()
      const user = opts.user()
      if (user) await mirror(user).catch(() => {})
    }).catch(err => { if (!committed) throw err })
  }

  // ---- through the server only (a member's Mac) ------------------------------
  const stateFile = () => join(root(), 'state.json')
  const workspaceOf = (): string => { try { return String(JSON.parse(readFileSync(stateFile(), 'utf8')).workspace ?? '') } catch { return '' } }
  /** The server's page becomes the local copy: every task as the server has it (its stamps, its product limits), the rest gone. */
  async function pull(): Promise<void> {
    const remote = await opts.server!.load(me())
    if (!remote) throw Error('Sign in with Sync to see the shared page.')
    keepMembers(remote.members)
    mkdirSync(tasksDir(), { recursive: true })
    const ids = new Set<string>()
    for (const task of remote.tasks) {
      if (!validId(task?.id)) continue
      ids.add(task.id)
      // `topics` is the server's reading of tags + hashtags; the files keep only what the task carries.
      const { topics: _topics, ...kept } = task as Task & { topics?: unknown }
      if (Array.isArray(kept.tags) && !kept.tags.length) delete kept.tags
      const file = join(tasksDir(), `${task.id}.json`), next = JSON.stringify(kept, null, 2) + '\n'
      if (!existsSync(file) || readFileSync(file, 'utf8') !== next) writeFileSync(file, next, 'utf8')
    }
    for (const name of readdirSync(tasksDir())) if (name.endsWith('.json') && !ids.has(name.slice(0, -5))) rmSync(join(tasksDir(), name), { force: true })
    writeList(stateFile(), { workspace: remote.workspace })
  }
  /**
   * An edit on a member's Mac: the task files are written as for git, then each goes to the server at once. The server
   * has the last word: what it refused (another product, offline) leaves the local copy as the server has it, and the error shows.
   */
  async function send(write: () => { paths: string[]; message: string } | null): Promise<void> {
    await job(async () => {
      if (!workspaceOf()) await pull()
      const workspace = workspaceOf(), done = write()
      if (!done) return
      const ids = [...new Set(done.paths.flatMap(path => /^tasks\/([A-Za-z0-9_-]+)\.json$/.exec(path)?.[1] ?? []))]
      try {
        for (const id of ids) {
          const task = readTask(join(tasksDir(), `${id}.json`))
          if (task) await opts.server!.put(workspace, task); else await opts.server!.remove(workspace, id)
        }
      } finally {
        // What the server stamped (a member signs with their key) or refused comes back right away.
        await pull().catch(() => {})
      }
    })
  }
  /** A picture would stay on this Mac: the server keeps no images, so the others would only see a gap. */
  const noImages = () => { if (serverOnly()) throw Error('Images stay on private tasks for now: the shared page of a workspace member has no images yet.') }

  /** Several tasks in one go: a shared batch is one commit. Every input is checked before anything is written. */
  async function saveMany(scope: TaskScope, inputs: TaskInput[], via?: 'ai'): Promise<TaskList> {
    const user = who(), by = scope === 'shared' ? me() : user
    // A member limited to one product: a new shared task without one is theirs, which is all the server lets them add.
    const limits = readMembers().find(m => m.key === by)?.products, onlyProduct = scope === 'shared' && isMemberKey(by) && limits?.length === 1 ? limits[0] : ''
    if (!Array.isArray(inputs) || !inputs.length) throw Error('Nothing to save.')
    inputs.forEach(check)
    if (inputs.some(input => input.list !== undefined && (scope === 'shared' || !liveList(user, input.list)))) throw Error(scope === 'shared' ? 'A shared task is in no list.' : 'That list no longer exists.')
    if (scope === 'personal') {
      const tasks = readPersonal(user)
      for (const input of inputs) {
        const at = input.id === undefined ? -1 : tasks.findIndex(task => task.id === input.id)
        if (input.id !== undefined && at < 0) throw Error('That task no longer exists.')
        const task = build(input, tasks[at], user, via)
        if (at < 0) tasks.push(task); else tasks[at] = task
      }
      writePersonal(user, tasks)
      return list()
    }
    // The old copies are read inside the job, after any sync that was already running.
    await change(() => {
      const made = inputs.map(input => {
        const old = input.id === undefined ? undefined : readTask(join(tasksDir(), `${input.id}.json`))
        if (input.id !== undefined && !old) throw Error('That task no longer exists.')
        return { old, task: build(old || input.product?.trim() || !onlyProduct ? input : { ...input, product: onlyProduct }, old, by, via) }
      })
      mkdirSync(tasksDir(), { recursive: true })
      for (const { task } of made) writeFileSync(join(tasksDir(), `${task.id}.json`), JSON.stringify(task, null, 2) + '\n', 'utf8')
      // A paste reassigns the tasks it moves and may renumber the ones around them.
      const verbs = [...new Set(made.map(({ old, task }) => verb(old, task)))], word = verbs.length === 1 ? verbs[0] : verbs.every(v => v === 'reorder' || v.startsWith('assign to')) ? 'move' : 'edit'
      // The trailer marks an agent's commit; the subject stays "<user>: <verb> <titles>" for older builds.
      return { paths: made.map(({ task }) => `tasks/${task.id}.json`), message: `${user}: ${word} ${titles(made.map(({ task }) => task))}${via ? '\n\nVia: AI session' : ''}` }
    })
    return list()
  }

  async function removeMany(scope: TaskScope, ids: string[]): Promise<TaskList> {
    if (!Array.isArray(ids) || !ids.length || !ids.every(validId)) throw Error('Invalid task id')
    const user = who()
    if (scope === 'personal') {
      writePersonal(user, readPersonal(user).filter(task => !ids.includes(task.id)))
      for (const id of ids) trash('personal', id)
      return list()
    }
    await change(() => {
      const gone = ids.flatMap(id => { const task = readTask(join(tasksDir(), `${id}.json`)); return task ? [{ ...task, id }] : [] })
      if (!gone.length) return null
      for (const task of gone) rmSync(join(tasksDir(), `${task.id}.json`), { force: true })
      const pictures = gone.filter(task => trash('shared', task.id)).map(task => `images/${task.id}`)
      return { paths: [...gone.map(task => `tasks/${task.id}.json`), ...pictures], message: `${user}: delete ${titles(gone)}` }
    })
    return list()
  }

  /** What came in from the others since `before`: changes not waiting to be seen before, and tasks gone; one notice for them. */
  function announce(user: string, before: Task[], waiting: Set<string>): void {
    const after = readShared(), now = new Set(after.map(task => task.id)), fresh = new Set(unseen(user, after))
    const changed = after.filter(task => fresh.has(task.id) && !waiting.has(task.id))
    const removed = before.filter(task => !now.has(task.id)).map(task => task.title)
    if (!changed.length && !removed.length) return
    // Tagged: @me is in the title or note now and was not in the copy before the pull.
    const tags = (task?: Task) => task ? (mentionsOf(`${task.title}\n${task.notes}`) as string[]).includes(user) : false
    const mentioned = changed.filter(task => tags(task) && !tags(before.find(t => t.id === task.id)))
    const prior = (t: Task) => before.find(b => b.id === t.id)?.request
    const requests = changed.filter(t => t.request?.status === 'pending' && t.assignee === user && prior(t)?.status !== 'pending')
    const answered = changed.filter(t => t.request && t.request.from === user && t.request.status !== 'pending' && prior(t)?.status === 'pending')
    // Who: the author of the changes; for deletions alone, the partner (or, on a member's Mac, whoever it was).
    const by = changed.find(t => t.updatedBy)?.updatedBy ?? (user === 'livio' ? 'ilai' : user === 'ilai' ? 'livio' : '')
    opts.notify?.({ by, changed, removed, ...(mentioned.length ? { mentioned } : {}), ...(requests.length ? { requests } : {}), ...(answered.length ? { answered } : {}) })
  }

  // ---- the server copy ------------------------------------------------------
  /**
   * The repo stays where both Macs keep the shared page; this copies it to the server and back, so the
   * iPhone app and the website see the same tasks. Per task the newer updatedAt wins. A task that was on both
   * sides at the last copy and is now missing from one was deleted there (`base`, kept per Mac). Edits from
   * the phone or the web come into the repo as commits of their own, signed by whoever made them.
   */
  const baseFile = join(dir, 'todos-server-base.json')
  async function mirror(user: TasksUser): Promise<Task[]> {
    if (!opts.server) return []
    const remote = await opts.server.load(user).catch(() => null)
    if (!remote) return []
    keepMembers(remote.members)
    let base: { workspace?: string; ids?: Record<string, string> } = {}
    try { base = JSON.parse(readFileSync(baseFile, 'utf8')) } catch {}
    const known = base.workspace === remote.workspace ? base.ids ?? {} : {}
    const mine = new Map(readShared().map(task => [task.id, task])), theirs = new Map(remote.tasks.map(task => [task.id, task]))
    const gone = new Map(remote.deleted.map(row => [row.id, row]))
    const write: Task[] = [], drop: Task[] = [], put: Task[] = [], remove: string[] = []
    for (const id of new Set([...mine.keys(), ...theirs.keys()])) {
      const here = mine.get(id), there = theirs.get(id)
      if (here && there) {
        const a = Date.parse(here.updatedAt) || 0, b = Date.parse(there.updatedAt) || 0
        if (a > b) put.push(here); else if (b > a) write.push(there)
      } else if (here) {
        const tomb = gone.get(id)
        if (tomb && Date.parse(tomb.deletedAt) >= (Date.parse(here.updatedAt) || 0)) drop.push(here); else put.push(here)
      } else if (there && validId(id)) {
        if (id in known) remove.push(id); else write.push(there)
      }
    }
    for (const task of put) await opts.server.put(remote.workspace, task)
    for (const id of remove) await opts.server.remove(remote.workspace, id)
    // A member's edit is committed by this Mac (the subject keeps "<partner>: …" for the Activity); the trailer says whose it was.
    const via = (task: Task) => isMemberKey(task.updatedBy) ? `TerminAI of ${nameOf(task.updatedBy)}` : (task as { updatedVia?: string }).updatedVia === 'web' ? 'the website' : 'iPhone app'
    for (const task of write) {
      const old = mine.get(task.id), next = clean({ ...task, updatedVia: undefined })
      mkdirSync(tasksDir(), { recursive: true })
      writeFileSync(join(tasksDir(), `${task.id}.json`), JSON.stringify(next, null, 2) + '\n', 'utf8')
      await git(clone, 'add', '--', `tasks/${task.id}.json`)
      if ((await git(clone, 'status', '--porcelain', '--', `tasks/${task.id}.json`)).trim())
        await git(clone, 'commit', '-q', '-m', `${ASSIGNEES.includes(task.updatedBy) ? task.updatedBy : user}: ${verb(old, next)} ${next.title}\n\nVia: ${via(task)}`)
    }
    for (const task of drop) {
      const by = gone.get(task.id)?.by
      await git(clone, 'rm', '-q', '-r', '--ignore-unmatch', '--', `tasks/${task.id}.json`, `images/${task.id}`)
      await git(clone, 'commit', '-q', '-m', `${by && ASSIGNEES.includes(by) ? by : user}: delete ${task.title}\n\nVia: iPhone app`)
    }
    if (write.length || drop.length) await push().catch(() => {})
    const ids = Object.fromEntries(readShared().map(task => [task.id, task.updatedAt]))
    const tmp = `${baseFile}.tmp`
    writeFileSync(tmp, JSON.stringify({ workspace: remote.workspace, ids }) + '\n', 'utf8')
    renameSync(tmp, baseFile)
    return write.filter(task => task.updatedBy !== user)
  }

  return {
    personalFile,
    tasksDir,
    list,
    /** This person's private lists, without reading any task: for the map in the sessions' instructions. */
    pages: (): TaskListPage[] => { const user = opts.user(); return user ? readLists(user).filter(page => !page.deletedAt).map(({ id, name, about }) => ({ id, name, ...(about ? { about } : {}) })) : [] },

    sync(): Promise<TaskList> {
      // Nothing is cloned until someone has said who they are, so a fresh profile stays offline.
      const user = opts.user()
      if (!user) return Promise.resolve(list())
      // A member's Mac: the server's page, every minute and after each edit.
      if (serverOnly()) return job(async () => {
        const first = !primed(), before = readShared(), key = me(), waiting = new Set(unseen(key, before))
        await pull()
        if (!first) announce(key, before, waiting)
      }).catch(() => {}).then(list)
      if (!opts.remote) return Promise.resolve(list())
      return job(async () => {
        if (await ready()) return
        const before = readShared(), waiting = new Set(unseen(user, before))
        // GitHub out of reach still leaves the phone and the web in sync: the server copy runs either way.
        let failed: unknown = null
        try {
          await pullRebase()
          if ((await git(clone, 'rev-list', '--count', '@{u}..HEAD')).trim() !== '0') await push()
        } catch (err) { failed = err }
        await mirror(user).catch(err => { console.warn('[todos] server copy failed:', err instanceof Error ? err.message : err) })
        if (failed) throw failed
        announce(user, before, waiting)
      }).catch(() => {}).then(list)
    },

    /** The person on this Mac has looked at these shared tasks as they are now. */
    markSeen(ids: string[]): TaskList {
      who()
      const user = me()
      const seen = readSeen(user) ?? {}
      for (const task of readShared()) if (ids.includes(task.id)) seen[task.id] = task.updatedAt
      writeSeen(user, seen)
      // The To-do button's dot counts the unseen ones too.
      opts.changed()
      return list()
    },

    /** Every change to the shared tasks, both people's, newest first: the To-do's Activity panel. */
    async activity(limit = 200): Promise<TaskActivity[]> {
      if (serverOnly() || !existsSync(join(clone, '.git'))) return []
      const log = await git(clone, 'log', '-n', String(Math.min(500, Math.max(1, limit))), '--format=%x1e%H%x1f%aI%x1f%s%x1f%b%x1f', '--name-only', '--', 'tasks/')
      return log.split('\x1e').filter(Boolean).map(entry => {
        const [hash, at, subject, body, files = ''] = entry.split('\x1f')
        const [, by = '', message = subject] = /^(\w+): (.*)$/.exec(subject) ?? []
        const ids = files.split('\n').flatMap(f => /^tasks\/([A-Za-z0-9_-]+)\.json$/.exec(f.trim())?.[1] ?? [])
        return { hash, at, by, ai: /^Via: AI/m.test(body), message, ids }
      }).filter(a => a.ids.length)
    },

    /** Every version of a shared task, newest first, from the repo's history. */
    async history(id: string): Promise<TaskVersion[]> {
      if (!validId(id)) throw Error('Invalid task id')
      if (serverOnly() || !existsSync(join(clone, '.git'))) return []
      const log = await git(clone, 'log', '-n', '60', '--format=%H%x1f%aI%x1f%s', '--', `tasks/${id}.json`)
      const versions: TaskVersion[] = []
      for (const line of log.split('\n').filter(Boolean)) {
        const [hash, at, message] = line.split('\x1f')
        let task: Task | null = null
        try { const json = await show(`${hash}:tasks/${id}.json`); task = json ? clean(JSON.parse(json)) : null } catch {}
        versions.push({ hash, at, message, by: task?.updatedBy ?? message.split(':')[0], task })
      }
      return versions
    },

    /** Adds an image under a task's note (bytes already made small by the caller). The same picture twice is kept once. */
    async addImage(scope: TaskScope, id: string, data: Buffer, ext: 'png' | 'jpg'): Promise<TaskList> {
      if (!validId(id)) throw Error('Invalid task id')
      if (!Buffer.isBuffer(data) || !data.length || data.length > MAX_IMAGE_BYTES || (ext !== 'png' && ext !== 'jpg')) throw Error('That image is too large.')
      const user = who(), name = `${createHash('sha256').update(data).digest('hex').slice(0, 12)}.${ext}`
      if (scope === 'shared') noImages()
      const by = scope === 'shared' ? me() : user
      const attach = (task: Task): Task | null => {
        if (task.images?.includes(name)) return null
        if ((task.images?.length ?? 0) >= MAX_IMAGES) throw Error(`A task holds up to ${MAX_IMAGES} images.`)
        return clean({ ...task, images: [...(task.images ?? []), name], updatedAt: romeIso(), updatedBy: by, updatedVia: undefined })
      }
      const put = () => { mkdirSync(imagesDir(scope, id), { recursive: true }); writeFileSync(join(imagesDir(scope, id), name), data) }
      if (scope === 'personal') {
        const tasks = readPersonal(user), at = tasks.findIndex(task => task.id === id)
        if (at < 0) throw Error('That task no longer exists.')
        const next = attach(tasks[at])
        if (next) { put(); tasks[at] = next; writePersonal(user, tasks) }
        return list()
      }
      await change(() => {
        const file = join(tasksDir(), `${id}.json`), old = readTask(file)
        if (!old) throw Error('That task no longer exists.')
        const next = attach(old)
        if (!next) return null
        put()
        writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8')
        return { paths: [`tasks/${id}.json`, `images/${id}/${name}`], message: `${user}: add image to ${old.title}` }
      })
      return list()
    },

    async removeImage(scope: TaskScope, id: string, name: string): Promise<TaskList> {
      if (!validId(id) || !validImage(name)) throw Error('Invalid image')
      const user = who(), by = scope === 'shared' ? me() : user
      const detach = (task: Task): Task | null => task.images?.includes(name) ? clean({ ...task, images: task.images.filter(n => n !== name), updatedAt: romeIso(), updatedBy: by, updatedVia: undefined }) : null
      if (scope === 'personal') {
        const tasks = readPersonal(user), at = tasks.findIndex(task => task.id === id), next = at < 0 ? null : detach(tasks[at])
        if (next) { tasks[at] = next; writePersonal(user, tasks); rmSync(join(imagesDir(scope, id), name), { force: true }) }
        return list()
      }
      await change(() => {
        const file = join(tasksDir(), `${id}.json`), old = readTask(file), next = old && detach(old)
        if (!old || !next) return null
        writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8')
        rmSync(join(imagesDir(scope, id), name), { force: true })
        return { paths: [`tasks/${id}.json`, `images/${id}/${name}`], message: `${user}: remove image from ${old.title}` }
      })
      return list()
    },

    /** Where an image of a task is on disk, or '' when it is not there (yet: the other Mac may not have pushed it). */
    imagePath(scope: TaskScope, id: string, name: string): string {
      if (!validId(id) || !validImage(name)) throw Error('Invalid image')
      const file = join(imagesDir(scope, id), name)
      return existsSync(file) ? file : ''
    },

    /**
     * `terminai todo start|done|reopen <task>` from a tab: the task by id, else by its whole title, else by a part of it
     * found in one task only, among those this person may change (theirs, Together, unassigned ones they made, private ones).
     * Starting records the tab on this Mac, so the row links to it.
     */
    async track(action: unknown, query: unknown, session?: Omit<TaskWorking, 'at'>): Promise<{ scope: TaskScope; task: Task }> {
      const next = action === 'start' ? 'doing' : action === 'done' ? 'done' : action === 'reopen' ? 'open' : null
      if (!next) throw Error('Use start, done or reopen.')
      if (typeof query !== 'string' || !query.trim()) throw Error('Which task? Give its id or title.')
      const user = who(), key = me(), all = list(), q = query.trim(), lower = q.toLowerCase()
      const tasks = [...all.shared.map(task => ({ scope: 'shared' as TaskScope, task })), ...all.personal.map(task => ({ scope: 'personal' as TaskScope, task }))]
      const pick = (pool: typeof tasks) => {
        for (const test of [(t: Task) => t.id === q, (t: Task) => t.title.toLowerCase() === lower, (t: Task) => t.title.toLowerCase().includes(lower)]) {
          let found = pool.filter(({ task }) => test(task))
          // A part of a title that finished tasks share too: the open ones, unless reopening.
          if (found.length > 1 && next !== 'open' && found.some(({ task }) => task.status !== 'done')) found = found.filter(({ task }) => task.status !== 'done')
          if (found.length) return found
        }
        return []
      }
      const found = pick(tasks.filter(({ scope, task }) => scope === 'personal' || isMine(task, key)))
      if (!found.length) {
        const theirs = pick(tasks.filter(({ scope, task }) => scope === 'shared' && !isMine(task, key)))[0]?.task
        throw Error(theirs ? `“${theirs.title}” is ${nameOf(theirs.assignee ?? theirs.createdBy)}’s task: only they change it.` : `No task matches “${q}”: see terminai todo --open.`)
      }
      if (found.length > 1) throw Error(`“${q}” matches ${found.length} tasks: ${found.slice(0, 5).map(({ task }) => `${task.title} (${task.id})`).join('; ')}. Give the id.`)
      const [{ scope, task }] = found
      // Written before the save, so the refresh at the end of the git job already shows the tab.
      const working = readWorking(user)
      if (next === 'doing' && session) working[task.id] = { tab: session.tab, name: session.name, at: romeIso() }
      else delete working[task.id]
      writeList(workingFile(user), working)
      const value = task.status === next ? all : await saveMany(scope, [{ id: task.id, status: next }], 'ai')
      // A private save and a shared one with nothing to commit send no refresh of their own.
      if (scope === 'personal' || task.status === next) opts.changed()
      return { scope, task: value[scope].find(t => t.id === task.id) ?? task }
    },

    /**
     * `terminai todo tag <task> +seo -onboarding` from a tab: adds (+seo or seo) and removes (-seo) topics of any task,
     * shared or private; `=seo,ads` sets the whole list, `=` clears it. Hashtags in the title and notes stay as they are.
     */
    async retag(query: unknown, changes: unknown): Promise<{ scope: TaskScope; task: Task }> {
      if (typeof query !== 'string' || !query.trim()) throw Error('Which task? Give its id or title.')
      if (!Array.isArray(changes) || !changes.length || !changes.every(c => typeof c === 'string')) throw Error('usage: terminai todo tag <task id or title> +seo -onboarding (or =seo,ads to set them all)')
      who()
      const all = list(), q = query.trim(), lower = q.toLowerCase()
      const tasks = [...all.shared.map(task => ({ scope: 'shared' as TaskScope, task })), ...all.personal.map(task => ({ scope: 'personal' as TaskScope, task }))]
      let found: typeof tasks = []
      for (const test of [(t: Task) => t.id === q, (t: Task) => t.title.toLowerCase() === lower, (t: Task) => t.title.toLowerCase().includes(lower)]) {
        found = tasks.filter(({ task }) => test(task))
        if (found.length > 1 && found.some(({ task }) => task.status !== 'done')) found = found.filter(({ task }) => task.status !== 'done')
        if (found.length) break
      }
      if (!found.length) throw Error(`No task matches “${q}”: see terminai todo --open.`)
      if (found.length > 1) throw Error(`“${q}” matches ${found.length} tasks: ${found.slice(0, 5).map(({ task }) => `${task.title} (${task.id})`).join('; ')}. Give the id.`)
      const [{ scope, task }] = found
      let tags = [...(task.tags ?? [])]
      for (const change of changes as string[]) {
        const op = change.trim()
        if (op.startsWith('=')) { tags = op.slice(1).split(/[\s,]+/).filter(Boolean).map(t => { const n = normalizeTag(t); if (!n) throw Error(`Invalid tag “${t}”: letters, digits, - and _ only, up to 32 characters.`); return n }); continue }
        for (const word of op.split(',').filter(Boolean)) {
          const remove = word.startsWith('-'), tag = normalizeTag(word.replace(/^[+-]/, ''))
          if (!tag) throw Error(`Invalid tag “${word}”: letters, digits, - and _ only, up to 32 characters.`)
          tags = remove ? tags.filter(t => t !== tag) : [...tags.filter(t => t !== tag), tag]
        }
      }
      tags = normalizeTags(tags)
      if (tags.length > MAX_TAGS) throw Error(`At most ${MAX_TAGS} tags on a task.`)
      if (JSON.stringify(tags) === JSON.stringify(task.tags ?? [])) return { scope, task }
      const value = await saveMany(scope, [{ id: task.id, tags }], 'ai')
      if (scope === 'personal') opts.changed()
      return { scope, task: value[scope].find(t => t.id === task.id) ?? task }
    },

    /**
     * `terminai todo add <title> --to <page>` from a tab: a new task at the end of a shared column or of a private
     * list. There is no default page: a task in the wrong place is worse than a question.
     */
    /** A request to the partner (`terminai todo request`): a task in their column that asks them to accept or decline it. */
    async request(title: unknown, notes?: unknown, urgent?: boolean): Promise<Task> {
      const user = who(), other: TasksUser = user === 'livio' ? 'ilai' : 'livio'
      if (serverOnly()) throw Error('Requests go between Ilai and Matteo for now: add a task to their column instead (terminai todo add … --to ilai).')
      if (typeof title !== 'string' || !title.trim() || (notes !== undefined && typeof notes !== 'string')) throw Error('usage: terminai todo request <title> [--note <text>] [--urgent]')
      const known = new Set(list().shared.map(t => t.id))
      const value = await saveMany('shared', [{ title, ...(notes ? { notes } : {}), assignee: other, request: { from: user, ...(urgent ? { urgent: true } : {}), status: 'pending', at: romeIso() } }], 'ai')
      const task = value.shared.find(t => !known.has(t.id) && t.title === title.trim())
      if (!task) throw Error('The request was not saved.')
      return task
    },
    /** Accept (it becomes in progress) or decline a request, with an optional message for the one who asked. */
    async answer(query: unknown, accept: boolean, reply?: unknown, via?: 'ai'): Promise<Task> {
      who()
      const user = me(), all = list().shared
      const q = typeof query === 'string' ? query.trim() : ''
      const task = all.find(t => t.id === q) ?? all.find(t => t.request && t.title.toLowerCase() === q.toLowerCase())
      if (!task?.request) throw Error('No such request.')
      if (task.assignee !== user) throw Error('That request is not for you.')
      const request = { ...task.request, status: accept ? 'accepted' as const : 'declined' as const, answeredAt: romeIso(), ...(typeof reply === 'string' && reply.trim() ? { reply: reply.trim().slice(0, 2000) } : {}) }
      const value = await saveMany('shared', [{ id: task.id, request, ...(accept && task.status === 'open' ? { status: 'doing' as const } : {}) }], via)
      return value.shared.find(t => t.id === task.id)!
    },
    async addTo(to: unknown, title: unknown, notes?: unknown, tags?: unknown): Promise<{ scope: TaskScope; page: string; task: Task }> {
      const user = who(), where = typeof to === 'string' ? to.trim().toLowerCase() : ''
      const columns: Record<string, Task['assignee']> = { matteo: 'livio', livio: 'livio', ilai: 'ilai', together: 'both', both: 'both', unassigned: null }
      // Each member's column by their first name (or whole name); a first name two members share takes the whole name.
      const members = readMembers().filter(m => isMemberKey(m.key)), taken = (n: string) => members.filter(m => firstName(m.name).toLowerCase() === n).length > 1
      for (const m of members) for (const name of [m.name.trim().toLowerCase(), firstName(m.name).toLowerCase()]) if (!(name in columns) && !taken(name)) columns[name] = m.key as Task['assignee']
      if (!where) throw Error(`Where? --to ${Object.keys(columns).filter(k => k !== 'livio' && k !== 'both' && !members.some(m => m.name.trim().toLowerCase() === k && firstName(m.name).toLowerCase() !== k)).join(', ')} or the name of a private list.`)
      if (typeof title !== 'string' || (notes !== undefined && typeof notes !== 'string')) throw Error('Invalid task')
      // --tags seo,onboarding (or "#seo #onboarding"): each one checked, so a typo is an error and not a silently missing topic.
      const words = typeof tags === 'string' ? tags.split(/[\s,]+/).filter(Boolean) : []
      if (tags !== undefined && (typeof tags !== 'string' || words.some(t => !normalizeTag(t)))) throw Error('Invalid --tags: words of letters, digits, - and _, e.g. --tags seo,onboarding')
      const shared = where in columns, target = shared ? null : pageNamed(user, to)
      const scope: TaskScope = shared ? 'shared' : 'personal', assignee = shared ? columns[where] : null
      const known = new Set(list()[scope].map(task => task.id))
      const value = await saveMany(scope, [{ title, ...(notes ? { notes } : {}), ...(words.length ? { tags: normalizeTags(words) } : {}), assignee, ...(target ? { list: target.id } : {}) }], 'ai')
      if (scope === 'personal') opts.changed()
      const task = value[scope].find(t => !known.has(t.id) && t.title === title.trim())
      if (!task) throw Error('The task was not saved.')
      return { scope, page: target ? target.name : assignee === null ? 'Unassigned' : nameOf(assignee), task }
    },

    /** A new private list, last; the sheet goes to it. Names stay one per list ("New list 2"), so a session told a name finds one list. */
    addList(name: unknown): TaskList {
      const user = who(), pages = readLists(user), base = listName(name), taken = (n: string) => pages.some(p => !p.deletedAt && p.name.toLowerCase() === n.toLowerCase())
      let free = base
      for (let i = 2; taken(free); i++) free = `${base} ${i}`
      return changeLists(user, [...pages, { id: randomUUID(), name: free }])
    },
    renameList(id: unknown, name: unknown): TaskList {
      const user = who(), pages = readLists(user), page = pages.find(p => p.id === id && !p.deletedAt), next = listName(name)
      if (!page) throw Error('That list no longer exists.')
      if (pages.some(p => p !== page && !p.deletedAt && p.name.toLowerCase() === next.toLowerCase())) throw Error(`There is a list called “${next}” already.`)
      page.name = next
      return changeLists(user, pages)
    },
    /** What a private list is for, from the sheet (by id) or from `terminai todo about <list> <text>` (by name); empty clears it. */
    describeList(id: unknown, about: unknown, byName = false): TaskList {
      if (typeof about !== 'string' || about.trim().length > 500) throw Error('A description is up to 500 characters.')
      const user = who(), pages = readLists(user), page = byName ? pages.find(p => p.id === pageNamed(user, id).id) : pages.find(p => p.id === id && !p.deletedAt)
      if (!page) throw Error('That list no longer exists.')
      if (about.trim()) page.about = about.trim(); else delete page.about
      return changeLists(user, pages)
    },
    /** A list and its tasks out of sight; restoreList brings them back within a day, then they go for good. */
    removeList(id: unknown): TaskList {
      if (id === DEFAULT_LIST) throw Error('The first list stays.')
      const user = who(), pages = readLists(user), page = pages.find(p => p.id === id && !p.deletedAt)
      if (!page) throw Error('That list no longer exists.')
      page.deletedAt = romeIso()
      return changeLists(user, pages)
    },
    restoreList(id: unknown): TaskList {
      const user = who(), pages = readLists(user), page = pages.find(p => p.id === id && p.deletedAt)
      if (!page) throw Error('That list is gone.')
      delete page.deletedAt
      return changeLists(user, pages)
    },

    save: (scope: TaskScope, input: TaskInput): Promise<TaskList> => saveMany(scope, [input]),
    saveMany,
    remove: (scope: TaskScope, id: string): Promise<TaskList> => removeMany(scope, [id]),
    removeMany,

    /**
     * Puts tasks back exactly as they were, for undo: same id, dates and authors, written the way save
     * writes them. A shared batch is one commit.
     */
    async restore(scope: TaskScope, tasks: Task[]): Promise<TaskList> {
      if (!Array.isArray(tasks) || !tasks.length) throw Error('Nothing to restore.')
      for (const task of tasks) {
        if (!task || typeof task !== 'object' || !validId(task.id) || !STATUSES.includes(task.status) || task.assignee === undefined) throw Error('Invalid task')
        if (!(['title', 'notes', 'product', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'] as const).every(field => typeof task[field] === 'string')) throw Error('Invalid task')
        check({ title: task.title, notes: task.notes, status: task.status, assignee: task.assignee, product: task.product, order: task.order, ...(task.tags === undefined ? {} : { tags: task.tags }) })
        if (task.images !== undefined && !(Array.isArray(task.images) && task.images.length <= MAX_IMAGES && task.images.every(validImage))) throw Error('Invalid task')
        if (task.list !== undefined && !validId(task.list)) throw Error('Invalid task')
      }
      const user = who(), back = tasks.map(task => clean(scope === 'shared' ? { ...task, list: undefined } : task))
      if (scope === 'personal') {
        const have = readPersonal(user), ids = new Set(have.map(task => task.id))
        writePersonal(user, [...have.map(task => back.find(t => t.id === task.id) ?? task), ...back.filter(task => !ids.has(task.id))])
        for (const task of back) untrash('personal', task.id)
        return list()
      }
      await change(() => {
        mkdirSync(tasksDir(), { recursive: true })
        for (const task of back) writeFileSync(join(tasksDir(), `${task.id}.json`), JSON.stringify(task, null, 2) + '\n', 'utf8')
        const pictures = back.filter(task => untrash('shared', task.id)).map(task => `images/${task.id}`)
        return { paths: [...back.map(task => `tasks/${task.id}.json`), ...pictures], message: `${user}: restore ${titles(back)}` }
      })
      return list()
    },

    /**
     * Private to shared (assigned to `assignee`, by default the user) or shared to private (into private
     * list `into`, by default the first), keeping the id and dates; `order` places it in the list it goes to. The task is written where it goes
     * before it leaves where it was, and a step that fails puts back what it changed: a failed move
     * leaves the task where it was, never nowhere.
     */
    async move(from: TaskScope, id: string, assignee?: Task['assignee'], order?: number, into?: string): Promise<TaskList> {
      if (!validId(id)) throw Error('Invalid task id')
      if (into !== undefined && !validId(into)) throw Error('Invalid list')
      if (assignee !== undefined && !validAssignee(assignee)) throw Error('Invalid assignee')
      if (order !== undefined && !Number.isFinite(order)) throw Error('Invalid order')
      const placed = order === undefined ? {} : { order }
      const user = who(), key = me(), file = join(tasksDir(), `${id}.json`), path = `tasks/${id}.json`
      if (from === 'shared' && into !== undefined && !liveList(user, into)) throw Error('That list no longer exists.')
      // Set inside the git job; `as` keeps TypeScript from treating them as never assigned.
      let before = undefined as string | null | undefined, added = false as boolean
      if (from === 'personal') {
        const task = readPersonal(user).find(t => t.id === id)
        if (!task) throw Error('That task no longer exists.')
        if (task.images?.length) noImages()
        try {
          await change(() => {
            before = existsSync(file) ? readFileSync(file, 'utf8') : null
            mkdirSync(tasksDir(), { recursive: true })
            writeFileSync(file, JSON.stringify(clean({ ...task, ...placed, list: undefined, assignee: assignee === undefined ? key as Task['assignee'] : assignee, updatedAt: romeIso(), updatedBy: key, updatedVia: undefined }), null, 2) + '\n', 'utf8')
            const pictures = existsSync(imagesDir('personal', id))
            if (pictures) cpSync(imagesDir('personal', id), imagesDir('shared', id), { recursive: true })
            return { paths: pictures ? [path, `images/${id}`] : [path], message: `${user}: share ${task.title}` }
          })
        } catch (err) {
          // Not committed: the next sync would commit the copy while the task is still private.
          if (before === null) { rmSync(file, { force: true }); rmSync(imagesDir('shared', id), { recursive: true, force: true }) }
          else if (before !== undefined) writeFileSync(file, before)
          throw err
        }
        writePersonal(user, readPersonal(user).filter(t => t.id !== id))
        rmSync(imagesDir('personal', id), { recursive: true, force: true })
        return list()
      }
      try {
        await change(() => {
          const old = readTask(file)
          if (!old) throw Error('That task no longer exists.')
          before = readFileSync(file, 'utf8')
          writePersonal(user, [...readPersonal(user).filter(t => t.id !== id), clean({ ...old, ...placed, list: into, assignee: null, updatedAt: romeIso(), updatedBy: user, updatedVia: undefined })])
          added = true
          const pictures = existsSync(imagesDir('shared', id))
          if (pictures) { cpSync(imagesDir('shared', id), imagesDir('personal', id), { recursive: true }); rmSync(imagesDir('shared', id), { recursive: true, force: true }) }
          rmSync(file)
          return { paths: pictures ? [path, `images/${id}`] : [path], message: `${user}: make private ${old.title}` }
        })
      } catch (err) {
        // Not committed: the next sync would commit the delete as "save unsynced changes".
        if (typeof before === 'string' && !existsSync(file)) { writeFileSync(file, before); if (existsSync(imagesDir('personal', id)) && !existsSync(imagesDir('shared', id))) cpSync(imagesDir('personal', id), imagesDir('shared', id), { recursive: true }) }
        if (added) { writePersonal(user, readPersonal(user).filter(t => t.id !== id)); rmSync(imagesDir('personal', id), { recursive: true, force: true }) }
        throw err
      }
      return list()
    },
  }
}
