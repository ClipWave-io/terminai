/** A kind of notification that can make a sound: team chat, calls ringing, a conversation done, requests, agents' and
 *  bots' messages, To-do changes, memory warnings, updates. */
export type SoundKind = 'chat' | 'call' | 'done' | 'request' | 'agent' | 'todo' | 'memory' | 'update'
/** The sounds macOS ships in /System/Library/Sounds. */
export const MAC_SOUNDS = ['Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero', 'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink']
export const SOUND_KINDS: SoundKind[] = ['chat', 'call', 'done', 'request', 'agent', 'todo', 'memory', 'update']
export type ThemeName =
  | 'dusk'
  | 'paper'
  | 'midnight'
  | 'forest'
  | 'ember'
  | 'mono'
  | 'nord'
  | 'rose'
  | 'phosphor'
  | 'ocean'
  | 'linen'
  | 'sand'
  | 'mint'

export interface AnsiRamp {
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export interface Theme extends AnsiRamp {
  name: ThemeName
  label: string
  /** true when the theme is dark; drives vibrancy + traffic-light appearance */
  dark: boolean
  background: string
  /** slightly lifted surface for the rail and dock */
  surface: string
  /** the rounded terminal pane itself */
  pane: string
  foreground: string
  dim: string
  accent: string
  cursor: string
  selection: string
  border: string
  shadow: string
}

export type WorkspacePane = 'files' | 'terminal' | 'browser'
export function normalizePaneOrder(value: unknown): WorkspacePane[] {
  const defaults: WorkspacePane[] = ['files', 'terminal', 'browser']
  return [...new Set([...(Array.isArray(value) ? value.filter((item): item is WorkspacePane => defaults.includes(item)) : []), ...defaults])]
}

export type RailSide = 'left' | 'right'

export type TasksUser = 'livio' | 'ilai'
/** Everyone in the workspace who is not one of the two partners: `u:<their user id>` on the server, on tasks and in the work log. */
export type MemberKey = `u:${string}`
export const isMemberKey = (key: unknown): key is MemberKey => typeof key === 'string' && /^u:[0-9a-f-]{36}$/.test(key)
/** A member of the workspace as the To-do knows them: their key (ilai, livio or u:<id>), name and product limits (null: all). */
export interface TaskMember { key: string; name: string; products: string[] | null }
export type TaskStatus = 'open' | 'doing' | 'done'
export type TaskScope = 'personal' | 'shared'

/** The private list of the tasks without a `list` field: the one there was before there were several. */
export const DEFAULT_LIST = 'private'

/** One to-do, in the format of the build-tasks repo README (one file per task there). */
export interface Task {
  id: string
  title: string
  notes: string
  /** Pictures under the note, file names in the task's own folder (images/<id>/ in the repo, todo-images/<id>/ for a private task). */
  images?: string[]
  status: TaskStatus
  /** a partner, Together, a member's own column (`u:<id>`), or Unassigned */
  assignee: TasksUser | 'both' | MemberKey | null
  /** free text, e.g. ManyMotions, Abracadabrax, ResumeNext */
  product: string
  /** Topics given to the task (seo, onboarding: lowercase, no '#'); with the #hashtags of its title and notes they are its topics (topicsOf in topics.ts). */
  tags?: string[]
  /** Place in its list after a cut and paste; without it the task sorts by Date.parse(createdAt). */
  order?: number
  /** A private task's list (TaskList.lists); without it, the first one. Never on a shared task. */
  list?: string
  /** ISO with the Europe/Rome offset */
  createdAt: string
  createdBy: string
  updatedAt: string
  updatedBy: string
  /** A request from one partner to the other: they accept or decline it, with a message. */
  request?: TaskRequest
  /** 'ai': the last change came from an agent in a tab (`terminai todo`), not from the person in the app */
  updatedVia?: 'ai'
}

export interface TasksSync {
  /** false when no shared repository is configured (the test build without TERMINAI_TASKS_REMOTE) */
  enabled: boolean
  syncing: boolean
  /** last successful pull/push, ISO with the Europe/Rome offset */
  lastSync: string | null
  error: string | null
}

export interface TaskList {
  personal: Task[]
  shared: Task[]
  sync: TasksSync
  /** ids of shared tasks the other person added or changed since this person last looked at them */
  unseen: string[]
  /** This person's private lists, the default one first; only on this Mac. */
  lists: TaskListPage[]
  /** The tab working on each task in progress, by task id; only on this Mac, never in the repo. */
  working: Record<string, TaskWorking>
  /** Who this person is on the shared page: 'ilai', 'livio' or a member's `u:<id>`; '' without a shared page. */
  me: string
  /** Everyone in the workspace, from the server's last answer (partners included); one column each beyond Ilai, Together and Matteo. */
  members: TaskMember[]
  /** true when the shared page goes through the server only (a member's Mac: no build-tasks repo) */
  server: boolean
}

/** A private list, shown as a page of the To-do sheet. */
export interface TaskListPage {
  id: string
  name: string
  /** What the list is for, in the user's words: sessions read it to know which list "here" is. */
  about?: string
}

/** Set by `terminai todo start` from a tab: which tab, by its browserKey (it outlives the pty id), and its name then. */
export interface TaskWorking {
  tab: string
  name: string
  /** ISO with the Europe/Rome offset */
  at: string
}

/** One version of a shared task, from the build-tasks history; task is null where a commit deleted it. */
export interface TaskVersion {
  hash: string
  /** commit time, ISO */
  at: string
  message: string
  by: string
  task: Task | null
}

/** What a sync brought in from the other Mac, for the notification. */
export interface TasksChange {
  by: string
  changed: Task[]
  removed: string[]
  /** new requests to this person, and answers to their requests */
  requests?: Task[]
  answered?: Task[]
  /** changed tasks whose title or note tags this person (@Ilai, @Matteo) and did not before */
  mentioned?: Task[]
}

/** One change to the shared tasks, by either person: a commit of the build-tasks repo. */
export interface TaskActivity {
  hash: string
  /** commit time, ISO */
  at: string
  by: string
  /** made by an agent in one of that person's tabs */
  ai: boolean
  /** what was done, e.g. "edit Fix login" */
  message: string
  /** the tasks the commit touched */
  ids: string[]
}

/** Who a note or title tags: @Matteo (or @Livio) and @Ilai. */
export function mentionsOf(text: string): TasksUser[] {
  const found = new Set<TasksUser>()
  for (const [, name] of text.matchAll(/(?:^|[^\w@])@(matteo|livio|ilai)\b/gi)) found.add(name.toLowerCase() === 'ilai' ? 'ilai' : 'livio')
  return [...found]
}

/** What the To-do sheet sends; the main process stamps the dates and authors. */
export type TaskInput = Partial<Pick<Task, 'id' | 'title' | 'notes' | 'status' | 'assignee' | 'product' | 'tags' | 'order' | 'list' | 'request'>>
export interface TaskRequest { from: TasksUser; urgent?: boolean; status: 'pending' | 'accepted' | 'declined'; reply?: string; at: string; answeredAt?: string }

/** Assigned to me or to both, or unassigned and created by me. resources/terminai.cjs repeats it for --mine. */
export function isMine(task: Task, user: string): boolean {
  return task.assignee === user || task.assignee === 'both' || (task.assignee === null && task.createdBy === user)
}

/**
 * What the tab's dot reports, in the terms that matter while you are running
 * agents in several tabs at once: green you can use, yellow is busy, blue wants
 * you, and 'question' when the agent has stopped on a prompt and is waiting for
 * an answer (a choice, a permission, the folder trust check, a plan) — the one
 * state no one should miss across a full rail.
 */
export type TabStatus = 'ready' | 'working' | 'waiting' | 'question' | 'exited'

/** The rail buckets a tab under its group when it has one, else under its folder. */
export function groupOf(tab: { group?: string; cwd: string }): string {
  return tab.group || tab.cwd
}

/** The name its owner gave the session; until then, the title the terminal sets for itself. */
export function tabLabel(tab: { customTitle?: string; title: string }): string {
  return tab.customTitle || tab.title
}

/** A Claude Code cloud session started from a tab (`claude --cloud`): it runs on Anthropic's machines, not this Mac. */
export interface CloudSession { id: string; url: string; title?: string }
export interface TabInfo {
  id: string
  title: string
  customTitle?: string
  /** the last cloud session this tab started: a ☁ in the sidebar, Open on claude.ai and Send a message in its menu */
  cloud?: CloudSession
  name?: string
  /** rail heading this tab sits under instead of its folder; set by `terminai open --group` */
  group?: string
  /** A colour the person gave the row in the sidebar (Colour in its right-click menu): a key of TAB_COLORS. */
  color?: string
  /** This conversation's own choice: may its agent bring Files / the browser forward (undefined: Settings decides). */
  autoFiles?: boolean
  autoBrowser?: boolean
  /** Share with…: this one conversation shared with people of an organisation (right-click › Share with…). */
  share?: TabShare
  /** tucked out of the rail; its folder heading counts it and can show it again */
  hidden?: boolean
  agent?: string
  browserKey?: string
  agentSession?: string
  agentArgs?: string[]
  /** its agent was in the middle of a turn when TerminAI quit: told to continue after the resume */
  wasWorking?: boolean
  /** its agent was running when TerminAI quit (an update restart included): it starts again at launch, not when opened */
  wasAlive?: boolean
  cwd: string
  /** best-effort: the foreground process name reported by the PTY's shell */
  process: string
  status: TabStatus
  /** Claude Code has run in this tab, so it is worth resuming on next launch */
  usedClaude: boolean
  exited: boolean
  /** epoch ms the session was opened — drives the "age" column */
  createdAt: number
  /** cumulative ms this tab has been the focused one */
  focusedMs: number
  /** epoch ms it was last focused, for "last used" */
  lastActiveAt: number
  /** epoch ms the conversation last did something (its agent started or finished a turn, or it was opened); kept across restarts */
  activityAt: number
  /** free-text scratch note the user keeps against this session */
  notes: string
  /** Claude Code session id minted for this tab; '' until `claude` has run */
  claudeSession: string
  /** the claude/codex under this tab is running right now, not just remembered */
  agentAlive?: boolean
}

/** A Claude Code account a tab can run on (src/main/accounts.ts). */
export interface ClaudeAccount {
  /** 'login' is the sign-in `/login` saved on this Mac; the others are setup-token accounts */
  id: string
  label: string
  login: boolean
  /** epoch ms until which this account's plan is out of usage; 0 when it can be used */
  exhaustedUntil: number
  /** plan usage (0-1) and window resets (epoch ms) from the last answer Anthropic gave this account */
  usage?: { fiveHour: number; fiveReset: number; week: number; weekReset: number; at: number }
}

export interface ClaudeAccounts {
  /** auto: a tab whose plan runs out moves by itself to the next account with usage left */
  mode: 'manual' | 'auto'
  /** the account new tabs start on */
  defaultId: string
  accounts: ClaudeAccount[]
}

/** Adding an account: `claude setup-token` runs out of sight and the user approves it in Chrome. */
export interface AccountFlow {
  id: string
  label: string
  stage: 'starting' | 'waiting' | 'saved' | 'error'
  /** the sign-in link, once claude has made it */
  url?: string
  error?: string
}

export interface ChromeProfile {
  dir: string
  name: string
}

/** What survives a restart. Order in the array is the user's priority order. */
export interface SavedTab {
  cwd: string
  customTitle?: string
  cloud?: CloudSession
  name?: string
  group?: string
  /** A colour the person gave the row in the sidebar (Colour in its right-click menu): a key of TAB_COLORS. */
  color?: string
  /** This conversation's own choice: may its agent bring Files / the browser forward (undefined: Settings decides). */
  autoFiles?: boolean
  autoBrowser?: boolean
  /** Share with…: this one conversation shared with people of an organisation (right-click › Share with…). */
  share?: TabShare
  hidden?: boolean
  agent?: string
  browserKey?: string
  agentSession?: string
  agentArgs?: string[]
  /** its agent was mid-turn when TerminAI quit: told to continue after the resume */
  wasWorking?: boolean
  wasAlive?: boolean
  /** the tab in front when TerminAI quit */
  open?: boolean
  /** restore only: start the conversation when the tab is opened, not at launch */
  later?: boolean
  /** restore only: without a conversation of its own in a folder other tabs work in, it starts a new one instead of `--continue` */
  fresh?: boolean
  title: string
  notes: string
  focusedMs: number
  /** epoch ms the conversation was last active, for sorting the sidebar by it */
  activityAt?: number
  /**
   * The PTY this tab was showing. Only meaningful while the app is still
   * running: closing the window on macOS leaves the shells alive, so reopening
   * matches on this and adopts the same session instead of starting a new one.
   * After a real quit no session matches and the tab restores from scratch.
   */
  ptyId?: string
  /**
   * Claude Code was in the foreground when the app closed. On the next launch
   * the tab picks the conversation back up rather than dropping you at a bare
   * prompt with the session still sitting there unresumed.
   */
  claude?: boolean
  /**
   * The exact conversation this tab was in. Without it, several tabs open on
   * one folder all resume the same "most recent" conversation and the rest are
   * lost.
   */
  claudeSession?: string
}

export interface VoiceClip {
  id: string
  text: string
  /** file:// URL of the synthesized audio, playable by an <audio> element */
  url: string
  /** absolute path on disk, used by "save a copy" */
  path: string
  engine: VoiceEngine
  createdAt: number
  /** id of the tab this clip is attributed to, best-effort; null when unknown */
  tabId: string | null
}

export type VoiceEngine = 'say' | 'elevenlabs' | 'local'

export interface VoicePrefs {
  enabled: boolean
  autoplay: boolean
  engine: VoiceEngine
  sayVoice: string
  elevenVoiceId: string
  /** Kokoro speaker id, used by the free on-device engine */
  localVoice: string
  /** 0..1, applied at playback time, not at synthesis time */
  volume: number
}

export interface Prefs {
  hiddenToolbarItems: string[]
  /** every top-bar icon in order, and which of them sit on the right */
  toolbarOrder: string[]
  toolbarRight: string[]
  /** the team chat's floating button, bottom right */
  chatButton: boolean
  paneOrder: WorkspacePane[]
  /** once: files moved to the right for everyone who had them on the left by default */
  filesRightV1?: boolean
  theme: ThemeName
  fontSize: number
  /** width of the tab rail in px; drag its inner edge to change */
  railWidth: number
  /** rail collapsed out of view; toggled with ⌘S. Width is remembered. */
  railHidden: boolean
  /** which edge the rail sits on; toggled with ⌥⌘S */
  railSide: RailSide
  /** voice dock collapsed out of view; toggled with ⌘D. Voice still generates. */
  voiceDockHidden: boolean
  voice: VoicePrefs
  /** false until the first-run welcome has been dismissed */
  seenWelcome: boolean
  /** what a tab you open starts: Claude Code or Codex with permissions skipped, or a plain shell */
  newTabAgent: 'claude' | 'codex' | 'none' | 'custom'
  /** what a new tab runs when newTabAgent is 'custom': the person's own command or alias */
  newTabCommand: string
  /** the built-in browser pane, still in beta: hidden unless turned on in Settings */
  browserBeta: boolean
  /** start TerminAI Browser, out of sight, when TerminAI starts (so its pane opens at once); off: only when asked for */
  browserAtLaunch: boolean
  /** install a downloaded update by itself at night, when nothing is running */
  nightUpdates: boolean
  /** a notice when a tab's conversation finishes a turn; a click opens that tab */
  doneNotices: boolean
  /** folders whose conversations stay out of the shared work log */
  worklogSkip: string[]
  /** tabs' conversations shared with the workspace unless a tab says otherwise (teambridge.ts) */
  shareConversations: boolean
  /** chose to use the app without an account: no sign-in screen at start; Sync asks when opened */
  skippedAccount: boolean
  /** the shared To-do page (columns per partner, synced through the build-tasks repo): Ilai's and Matteo's Macs; everyone else has private lists */
  teamTasks: boolean
  /** messages from others' agents and bots: ask before typing them in, or allow all */
  /** ask each time, let them in, or always answer them in a side conversation (a fork of the tab's conversation) */
  agentMessages: 'requests' | 'ask' | 'allow' | 'side'
  /** 2 once 'requests' became the default (an older Mac on Ask me or Side conversation moved to it once) */
  agentMessagesV: number
  /** where a requests session starts (empty: the home folder) */
  requestsFolder: string
  /** per teammate (their user id): the workspace key of their requests session and the day it started (teambridge.ts) */
  requestSessions: Record<string, { key: string; day: string }>
  /** every requests session's workspace key, today's and earlier ones: reach Shared conversations only (control.ts) */
  requestKeys: string[]
  /** folder -> what the partner may see of conversations there (sharing.ts) */
  folderSharing: Record<string, FolderMode>
  /** per tab (its workspace key): true shared, false private, whatever the default */
  tabSharing: Record<string, boolean>
  /** A tab's own choice from the privacy selector beside its account: it beats tabSharing and every folder rule. */
  tabModes: Record<string, 'shared' | 'private' | 'off'>
  /** Which tab each conversation ran in (its session id → the tab's key), kept after the tab closes, so the work log applies that tab's choice to it. */
  sessionTabs: Record<string, string>
  /** sidebar sessions bucketed under a heading per folder */
  groupByFolder: boolean
  /** the sidebar lists the most recently active conversations first (and folders by their newest one) */
  railRecent: boolean
  /** Where a new chat lands: at the bottom of its folder (or of the list), or at the top. */
  newTabsAt: 'bottom' | 'top'
  /** Claude Code and Codex tabs open as a chat (only messages and answers); the terminal is one click away. */
  cleanView: boolean
  /** Files and the browser open by themselves when an agent shows a file or uses the browser (each conversation can override). */
  autoShowFiles: boolean
  autoShowBrowser: boolean
  /** The terminal, the browser and Files one above the other instead of side by side. */
  paneStack: boolean
  /** each conversation in the sidebar shows when it was last active */
  railTimes: boolean
  /** after a restart every conversation starts again at once (spaced out), not only the open and working ones */
  resumeAll: boolean
  /** a soft chime in TerminAI for each new team chat message (besides the macOS notification) */
  chatSound: boolean
  /** which notifications make a sound (Settings › Notifications › Sounds); every kind can be on or off */
  sounds: Record<SoundKind, boolean>
  /** the macOS sound each kind plays (Settings › Notifications › Sounds); missing: its default */
  soundNames: Partial<Record<SoundKind, string>>
  /** Claude Code's "do you trust this folder" answered Yes for every folder a tab opens in (Settings › General) */
  autoTrust: boolean
  /** the organisation (workspace) picked in Sync: the team chat, files and Sync use it; '' is the first one */
  workspaceId: string
  /** Claude in Chrome on by default in Claude Code (claudeInChromeDefaultEnabled), set once when this is on */
  chromeByDefault: boolean
  /** Which browser Claude in Chrome is used in: TerminAI Browser (inside TerminAI) or the person's own Google Chrome. Told to the agents in their guide. */
  claudeInChromeBrowser: 'terminai' | 'chrome'
  /** TerminAI Browser's profile: a Chrome profile's folder name ("Profile 3") it mirrors, or '' for every Chrome profile mixed */
  browserProfile: string
  /** Minutes without use after which TerminAI Browser closes (0: never) */
  browserIdleClose: number
  /** who edits the to-do list on this Mac; '' until chosen in the To-do sheet */
  tasksUser: TasksUser | ''
  /** A member's key on the server (`u:<id>`), set when they sign in: their shared page goes through the server, not git; '' on the partners' Macs */
  tasksKey: MemberKey | ''
  /** columns of the shared To-do page tucked away on this Mac: 'livio', 'ilai', 'both' or a member's `u:<id>` */
  todoHiddenColumns: string[]
  /** the To-do shows only these products; '' stands for tasks without one; empty: every task */
  todoProducts: string[]
  /** the Activity panel beside the To-do columns is open */
  todoActivity: boolean
  /** ISO: the newest change the Activity panel has shown; later ones by the other person count as new */
  todoActivitySeen: string
  /** restored on launch, in the user's chosen priority order */
  tabs: SavedTab[]
}

export const RAIL_MIN = 150
export const RAIL_MAX = 460
export const RAIL_DEFAULT = 224

export const DEFAULT_PREFS: Prefs = {
  hiddenToolbarItems: [],
  toolbarOrder: ['terminal', 'browser', 'files', 'team', 'settings', 'macguard', 'notices', 'chat', 'todo', 'maximize', 'sessions', 'sidebar'],
  toolbarRight: ['macguard', 'notices', 'chat', 'todo', 'maximize', 'sessions', 'sidebar'],
  chatButton: true,
  paneOrder: ['terminal', 'browser', 'files'],
  theme: 'midnight',
  fontSize: 13,
  railWidth: RAIL_DEFAULT,
  railHidden: false,
  railSide: 'left',
  voiceDockHidden: false,
  voice: {
    enabled: true,
    autoplay: true,
    // Local first: free, on-device, and good. synthesize() walks down to
    // ElevenLabs and then `say` when it is not installed.
    engine: 'local',
    sayVoice: 'Samantha',
    elevenVoiceId: '21m00Tcm4TlvDq8ikWAM',
    localVoice: 'af_heart',
    volume: 1,
  },
  seenWelcome: false,
  newTabAgent: 'claude',
  newTabCommand: '',
  browserBeta: false,
  browserAtLaunch: false,
  nightUpdates: true,
  doneNotices: true,
  worklogSkip: [],
  shareConversations: false,
  skippedAccount: false,
  teamTasks: false,
  agentMessages: 'requests',
  agentMessagesV: 2,
  requestsFolder: '',
  requestSessions: {},
  requestKeys: [],
  tabSharing: {},
  tabModes: {},
  sessionTabs: {},
  folderSharing: {},
  groupByFolder: true,
  railRecent: false,
  newTabsAt: 'bottom',
  cleanView: true,
  autoShowFiles: true,
  autoShowBrowser: true,
  paneStack: false,
  railTimes: false,
  resumeAll: false,
  chatSound: true,
  sounds: { chat: true, call: true, done: true, request: true, agent: true, todo: true, memory: true, update: false },
  soundNames: {},
  autoTrust: true,
  workspaceId: '',
  chromeByDefault: true,
  claudeInChromeBrowser: 'terminai',
  browserProfile: '',
  browserIdleClose: 15,
  tasksUser: 'ilai',
  tasksKey: '',
  todoHiddenColumns: [],
  todoProducts: [],
  todoActivity: false,
  todoActivitySeen: '',
  tabs: [],
}

/** One person's day in the work log (src/main/worklog.ts), as the server keeps it. Minutes are working time. */
export interface WorkConversation { tool: 'Claude' | 'Codex'; title: string; place: string; start: string; end: string; activeMinutes: number; done: { at: string; text: string }[] }
export interface WorkDay { day: string; person: string; workingMinutes: number; projects: { place: string; minutes: number }[]; conversations: WorkConversation[]; writtenAt: string }

export type FolderMode = 'shared' | 'private' | 'off'

/** The sidebar row colours (right-click › Colour). */
export const TAB_COLORS: Record<string, string> = { red: '#e5484d', orange: '#f76b15', yellow: '#e2b93b', green: '#30a46c', teal: '#12a594', blue: '#3e63dd', purple: '#8e4ec6', pink: '#d6409f' }

/** Share with…: the organisation the conversation is mirrored into, and the people (members there) who may read and message it. */
export interface TabShare { company: string; companyName?: string; people: { id: string; name: string }[] }
