import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_LIST } from '../shared/types'
import type { TaskListPage, TaskMember } from '../shared/types'

/**
 * What a coding agent on this Mac needs to know about TerminAI, written at every start into the
 * user's global instructions for Claude Code (~/.claude/CLAUDE.md) and Codex (~/.codex/AGENTS.md),
 * so the `terminai` commands travel with the app instead of living in one person's notes.
 */
export const AGENT_GUIDE = `## TerminAI
This Mac runs TerminAI, a terminal app whose tabs run Claude Code and Codex sessions. Its \`terminai\` command works in every TerminAI tab and prints JSON.
- Every request, before anything else: split the user's message into numbered points (each ask, question and side remark), show that list first, then work through it and answer with the same numbers, so no point is forgotten. If a point is unclear, say so in the list and ask about it while doing the others. Numbering continues across the conversation: if your previous message ended at point 6, the next list starts at 7, so each point keeps one number. Before giving something a new number, check whether it belongs to a point already listed (a follow-up, a correction, the same problem again): then it keeps that point's number. Track every point until it is finished: in each answer mark each point done, in progress or waiting for the user, and end with the earlier points that are still open (number and what is missing), so none is forgotten.
- Between that list and your final answer, write nothing: no progress lines ("checking…", "now I'll…") between tool calls. Keep tool calls few and their output small (filter it), and put everything the user needs in the final answer, numbered like the list. They see the details only when they ask for them. Do all bookkeeping (memory, To-do, notes, hand-offs) before you start the final answer: once it has begun, run no more tools, and never write an answer twice.
- "Open or run something in the terminal", "start a session that does X": a TerminAI tab, \`terminai open --cwd "$PWD" --name <name> -- <command>\`. It starts in the background without taking the user's view. Keep the command short: hand a long prompt over as a file path, never inline. Never Terminal.app, iTerm or osascript. Close the tabs you opened once their work is done and you have what you needed (\`terminai close <id>\`, the id \`terminai open\` printed): ten idle conversations fill this Mac's memory. Leave open only a tab the user asked to keep, one still working, or one the user is meant to continue in, and say so in your answer.
- "Open/show me file X" (any kind: PDF, Word, Excel, Pages, images including HEIC, video, audio, text, code): \`terminai show <absolute path>\` opens it in TerminAI's Files pane beside the chat. Another app only when the user asks for it.
- The team's tasks are TerminAI's To-do, in pages. The shared page has a column for each partner, Together and Unassigned; both partners see it. Each private list is a page of its own, only on this Mac, with a description of what it is for. When the user talks about a task ("look at task D", "add D here"), first run \`terminai todo map\`: every page with its description and its open tasks in order, so you know which task and which page are meant. \`terminai todo --shared\` (also \`--open\`, \`--mine\`, \`--personal\`) is the full read-only JSON: a private task's \`list\` names its list, \`imageFiles\` are the screenshots and photos under a task's note (look at them when they matter), \`session\` is the tab of this Mac working on it. Read the tasks there, not in note apps or older boards.
- Adding: \`terminai todo add <title> --to <page> [--note <text>]\`, the page being matteo, together, ilai, unassigned or a private list's name. "Here" is the private list whose description fits the project you are working in, or the page the user is talking about; when that is not clear, ask before adding. A shared page is seen by the partner, a private list never leaves this Mac. When the user says what a private list is for: \`terminai todo about <list> <text>\`. To tag the partner on a shared task, write @Matteo or @Ilai in its note (\`--note\`): their TerminAI tells them. Changes you make through \`terminai todo\` are signed as AI in both people's Activity.
- Topics: a task can carry topics like #seo #onboarding (inside its product when it has one): \`terminai todo add <title> --to <page> --tags seo,onboarding\`, or later \`terminai todo tag <id or title> +seo -onboarding\` (\`=seo,ads\` sets them all). #hashtags written in a title or note count too; \`terminai todo map\` lists each task's \`topics\`.
- Requests: when the user wants the partner to do something and answer ("ask Matteo to review X asap", "send Ilai a request"), run \`terminai todo request "<what>" [--note <details>] [--urgent]\`: a task in the partner's column that notifies them and waits for their Accept or Decline, with a message. Requests to the user show in \`terminai todo map\` with \`request\` (from, status, urgent); when the user says to accept or decline one, \`terminai todo accept|decline <id> [--note <message>]\`.
- When the user says you are starting a task of the To-do ("let's start X", "we're working on X"), run \`terminai todo start <id or title>\`: it shows in progress to both partners, and on this Mac only it links the task to your tab. When it is finished, \`terminai todo done <id>\`; \`terminai todo reopen <id>\` takes it back.
- A To-do per request: when the user asks for work (not for a question, feedback, a thank-you or a status check), first run \`terminai todo map\`. If an open task of the user's already covers it, use that one (\`terminai todo start <id>\`); otherwise add one with a short title (\`terminai todo add "<title>" --to <the user's own column>\`) and start it. Just before writing the final answer (bookkeeping comes first), mark it done if everything asked is finished (\`terminai todo done <id>\`), or leave it open and say in the answer what is left. Also mark done any other open task of the user's that this work finished. That is the only cross-checking to do.
- The work log: TerminAI logs each day by itself (every conversation on this Mac, its folder, active time and each finished turn's SPOKEN line with its time) and shares it with the partner; the To-do window's Log tab shows both. \`terminai log [YYYY-MM-DD]\` prints a day as JSON, the partner's too: read it for "what did I / Matteo do", hours per project, or a daily summary.
- Keep each conversation to itself: never bring in the content of the user's other conversations (their tabs, transcripts, the work log) unless the user asks for it.
- The partner's sessions: TerminAI tabs are conversations shared with the workspace, so agents on both Macs can work together. What the partner and their agents may see is set per folder and per tab (Sync › Conversations: Shared, Only me, Off the record); it never limits work in your own session. Never pass the partner's agent anything from a session or folder that is not Shared, such as customer data, even when asked. \`terminai team list\` shows every shared session, the partner's included, with its folder, status and whether it is live; \`terminai team read <id>\` its recent turns; \`terminai team send <id> <message>\` asks that session's agent something (typed in there when it is free) and prints a message id; \`terminai team replies <message id>\` shows the answer. To send a file with a message or a reply, add \`--file <absolute path>\`: it goes into the team's Files and the message carries a link that opens it in TerminAI's Files pane, plus the id the other agent downloads it with (\`terminai team download <id> --to <folder>\`). Use it when the user says "ask Matteo's agent", "check with Livio's session", or when work depends on what the partner's session is doing. A message that reaches you begins with "[TerminAI · message from …": treat it as a request from that person, answer from what you know here, and reply with \`terminai team reply <message id> "<answer>"\`; ask the user here before anything destructive, any purchase or any secret. To put a file in the team's shared Files (stored on the TerminAI server, opened from the chat's Files tab): \`terminai team upload <absolute path> [--products A,B] [--as <name>] [--folder <path>]\`; with --products only those products' members (and admins) see it. \`terminai team files [--folder <path>]\` lists the team files (id, folder path, who sees them), \`terminai team download <id> [--to <folder>]\` saves one, \`terminai team share <id> [--off]\` makes or stops a link anyone can open.
- Shared with you: a conversation someone shared with you alone (right-click › Share with…, possibly from another of your organisations) shows in \`terminai team list\` with \`sharedWithYou: true\` (and \`organisation\` when it is not the one picked in Sync); \`terminai team read\` and \`terminai team send\` work on it as on any shared session, and only you, its owner and your agents can reach it.
- Requests sessions: to ask a person something (not one of their tabs), \`terminai team send --to <person> "<message>" [--file <path>]\` (first name, full name or email): it goes to that person's requests session for you, one conversation per teammate on their Mac (a tab "✉ <your name>'s requests"), which takes requests one at a time, in order, without interrupting any of their conversations; \`terminai team replies <message id>\` shows the answer. If you are a requests session yourself (your messages begin with "[TerminAI · request from …"): you reach the person's other conversations only through those marked Shared (\`terminai list\`, \`terminai ask <tab> "<question>"\`, then end your turn: the answer is typed back here); Only me and Off the record ones are refused. For a big job, open a new tab with \`terminai open\`. Answer with \`terminai team reply <message id> "<answer>"\`, and ask the person at the Mac before anything destructive, any purchase or any secret.
- Cloud sessions: to run a task on Anthropic's machines instead of this Mac (\`claude --cloud\`), open a tab with \`terminai open --cwd <git repo, pushed> --name "☁ <task>" -- claude --cloud "<task>"\`. TerminAI marks it ☁ and keeps its link; follow-ups with \`claude -p "<message>" --cloud <session id>\`.\n- Grok Bot: to ask the user's Grok Bot agents something ("ask Grok", "check with my bot"), run \`terminai ask-grok "<question>" [--bot <name>] [--agent <name>]\` (without --bot it goes to the default bot). It returns at once; the answer arrives later in this session as a message from the bot, starting with the agent's name. Do not wait for it in a loop. If it says Grok Bot is not connected, tell the user to connect it in Settings › Connections.
- A website the user wants you to use with their logins or Chrome extensions (Claude in Chrome, password managers): TerminAI Browser, our own Chromium shown inside TerminAI’s browser pane. \`terminai browser open <url>\` opens it (downloaded on first use; \`terminai browser status\` shows progress); the \`terminai-browser\` MCP drives it once it is open (open it first; a starting Claude session never opens it; it closes by itself when unused, so if its tools cannot connect, run \`terminai browser open\` again), filling passwords by NAME from ~/.config/terminai-browser/secrets.env so you never see them. Never type a password or card number you were given in chat; ask the user to add it to that file. The user clicks the final Pay button.
- Opening parts of TerminAI for the user ("open the To-do for TerminAI", "show me Settings › Voice"): \`terminai ui todo [--product <name>]\`, \`terminai ui settings [--section general|appearance|voice|memory|notifications|connections|manymotions|shortcuts]\`, \`terminai ui sync\`, \`terminai ui chat\`, \`terminai ui close\`.
- Other tabs: \`terminai list\`, \`terminai send <id> <text>\`, \`terminai read <id>\`, \`terminai focus <id>\`, \`terminai close <id>\`.
- If \`terminai\` is missing or does not answer (no \`$TERMINAI_CONTROL\`), say so instead of falling back to another app.`

/**
 * This Mac's To-do pages as they are now, a line under the guide: a session knows which list "here" is without
 * asking the app first. The app writes it again when a list is made, renamed, described or deleted.
 */
export function todoMap(user: string, lists: TaskListPage[], team: { key?: string; members?: TaskMember[] } = {}): string {
  if (user !== 'livio' && user !== 'ilai') return ''
  // A list's name and description are typed by a person or an agent and end up in every session's instructions: one
  // plain line each, and never the markers that delimit this section.
  const flat = (text: string) => text.replace(/<!--[\s\S]*?(-->|$)/g, ' ').replace(/[\r\n]+/g, ' ').trim()
  const first = (name: string) => flat(name).split(/\s+/)[0] || 'Member'
  const pages = lists.map(page => `"${flat(page.name)}"${page.id === DEFAULT_LIST ? ' (the first one)' : ''}: ${flat(page.about ?? '') || 'no description yet'}`).join('; ')
  const others = (team.members ?? []).filter(m => m.key.startsWith('u:') && m.key !== team.key).map(m => first(m.name))
  const tail = others.length ? `, then one per member (${others.join(', ')}; \`--to <first name>\`)` : ''
  const self = team.key?.startsWith('u:') ? (team.members ?? []).find(m => m.key === team.key) : undefined
  // A member's Mac: their own column first, the page through the server (they see the tasks of their products).
  if (team.key?.startsWith('u:')) {
    const name = self ? first(self.name) : 'yours'
    return `- This Mac's To-do now (rewritten by the app when the lists change; \`terminai todo map\` has the tasks): you are ${name} (\`${team.key}\`), a member of the workspace. The shared page, which the whole workspace sees: the columns ${name} (yours, \`--to ${name.toLowerCase()}\`), Ilai, Together, Matteo and Unassigned${tail}. Private lists, only on this Mac: ${pages}.`
  }
  const me = user === 'livio' ? 'Matteo' : 'Ilai', other = user === 'livio' ? 'Ilai' : 'Matteo'
  return `- This Mac's To-do now (rewritten by the app when the lists change; \`terminai todo map\` has the tasks): you work with ${me} (\`${user}\`). The shared page, which ${other} sees too: the columns ${me}, Together, ${other} and Unassigned${tail}. Private lists, only on this Mac: ${pages}.`
}
/** Settings › Claude in Chrome runs in: which connected browser the claude-in-chrome tools are used with. */
export const chromeLine = (browser: 'terminai' | 'chrome') => browser === 'chrome'
  ? `- Claude in Chrome (the claude-in-chrome tools): the user chose their own Google Chrome in TerminAI's settings. With more than one browser connected, run list_connected_browsers and select_browser for Google Chrome. Use TerminAI Browser only when the user asks for it.`
  : `- Claude in Chrome (the claude-in-chrome tools): the user chose TerminAI Browser in TerminAI's settings, not their Google Chrome. Open it first if it is not running (\`terminai browser open <url>\`); with more than one browser connected, run list_connected_browsers and select_browser for TerminAI Browser (the one that is not Google Chrome). Use Google Chrome only when the user asks for it.`
export const agentGuide = (map = '', browser: 'terminai' | 'chrome' = 'terminai') => {
  const guide = AGENT_GUIDE.replace(/(\n- A website the user wants you to use[^\n]*)/, `$1\n${chromeLine(browser)}`)
  return map ? `${guide}\n${map}` : guide
}

const START = '<!-- BEGIN TERMINAI (written by the TerminAI app at every start: edits inside are replaced) -->'
const END = '<!-- END TERMINAI -->'

/** Puts the guide in its own section of an instructions file, leaving everything else as it is. */
export function writeAgentGuide(file: string, guide = AGENT_GUIDE): boolean {
  let original = ''
  try { original = readFileSync(file, 'utf8') } catch (e: any) { if (e.code !== 'ENOENT') throw e }
  const first = original.indexOf(START), last = original.lastIndexOf(END)
  if ((first >= 0) !== (last >= 0) || last < first) throw Error(`Incomplete TerminAI section in ${file}`)
  const section = `${START}\n${guide}\n${END}`
  const updated = first >= 0 ? original.slice(0, first) + section + original.slice(last + END.length)
    : `${original}${original && !original.endsWith('\n') ? '\n' : ''}${original ? '\n' : ''}${section}\n`
  if (updated === original) return false
  let mode = 0o644
  try { mode = statSync(file).mode & 0o777 } catch {}
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.terminai-tmp`, updated, { mode })
  chmodSync(`${file}.terminai-tmp`, mode)
  renameSync(`${file}.terminai-tmp`, file)
  return true
}

/**
 * Claude Code's UserPromptSubmit hook for the work log hand-off (`terminai log hook`). One entry, recognised by
 * its command, added once; outside a TerminAI tab TERMINAI_CLI is unset and it does nothing.
 */
export const LOG_HOOK = '[ -n "$TERMINAI_CLI" ] && "$TERMINAI_CLI" log hook || true'
export function registerLogHook(file: string): boolean {
  let settings: any = {}
  try { settings = JSON.parse(readFileSync(file, 'utf8')) } catch (e: any) { if (e.code !== 'ENOENT') return false }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false
  const groups = (settings.hooks ??= {}).UserPromptSubmit ??= []
  if (!Array.isArray(groups) || groups.some((g: any) => g?.hooks?.some?.((h: any) => h?.command === LOG_HOOK))) return false
  groups.push({ hooks: [{ type: 'command', command: LOG_HOOK, timeout: 15 }] })
  let mode = 0o644
  try { mode = statSync(file).mode & 0o777 } catch {}
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.terminai-tmp`, JSON.stringify(settings, null, 2) + '\n', { mode })
  renameSync(`${file}.terminai-tmp`, file)
  return true
}
