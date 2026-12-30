// Collector: reads each bot's Claude Code, Codex, omp and Antigravity transcripts, all local Pi sessions, plus every project's factory run log,
// and builds the numbers the panel shows. Pure Node, no Orca API, so it can be tested on its own.
// Only numbers and short titles leave this file: prompt and reply text is never stored.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as readline from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { Attributor, baseName, chars, emptyOwn, toolCat, toolKey, type Breakdown, type Cat, type Own, type Step } from './attrib'
import { addHit, limitOf, type LimitHit } from './limits'

export type Tok = { inp: number; cw: number; cr: number; out: number; calls: number }
export type DayModel = Tok & { day: string; model: string }
export type Session = {
  id: string
  bot: string
  prov: 'claude' | 'codex' | 'omp' | 'antigravity' | 'pi'
  kind: string // station:<name> | chat
  project: string // factory project name, or ''
  projectPath: string
  rows: DayModel[]
  noreply: boolean
  t0: number
  t1: number
  ws: string // bot worktree name of the run, e.g. bot-reviewer-20261130T101045 or bot-reviewer-20261202T124237-48211-17250
  pr: number // best guess of the PR this run worked on, 0 when unknown
  sub: boolean
  /** Where the tokens went, per day (see attrib.ts). */
  bd: Breakdown
  /** Per model call, for the replay. */
  steps: Step[]
  /** Context size of the first call. */
  startup: number
  compactions: number
  /** Limits the run hit (Claude only), when any. */
  limits?: LimitHit[]
}
type FileEntry = { size: number; mtime: number; session: Session | null }
type Cache = { v: number; files: Record<string, FileEntry> }

import { readLog, type Run } from './runlog'
export type { Run }

// BOT_METRICS_HOME points the collector at another home folder (tests use a made-up one).
const HOME = process.env.BOT_METRICS_HOME || os.homedir()
const CACHE_VERSION = 11
export const STATE_DIR = path.join(HOME, '.orca', 'state', 'bot-metrics')
// The version is in the file name, so two copies of the plugin on different versions keep their own cache.
const CACHE_FILE = path.join(STATE_DIR, `cache-v${CACHE_VERSION}.json`)
const BOT_NAMES: Record<string, string> = { monicai: 'Monica', 'big-head': 'Big Head' }

/** A bot's display name from its folder; a bot from another host is `<folder>@<host>` and shows the host. */
export function botName(folder: string): string {
  const at = folder.indexOf('@')
  if (at > 0) return `${botName(folder.slice(0, at))} (${folder.slice(at + 1)})`
  return BOT_NAMES[folder] ?? folder.charAt(0).toUpperCase() + folder.slice(1)
}
export function total(t: Tok): number {
  return t.inp + t.cw + t.cr + t.out
}
export function dayOf(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// The project path is a POSIX one or a Windows one (C:\x or C:/x).
const STATION_RE = /Project: (\S+) \((\/[^,)]+|[A-Za-z]:[\\/][^,)]+),.*?Station: ([\w-]+)/
// The run's folder, under <project>-wt or an Orca workspace folder. Read from the raw JSON line, where a
// Windows path's backslashes are doubled: -wt\\bot-….
const WS_RE = /[\\/](bot-[a-z-]+-\d{8}T\d{6}(?:-\d+-\d+)?)(?![\w-])/
const PR_RES = [/verdict\.sh (\d{1,5}) /g, /pull\/(\d{1,5})/g, /\bPR=(\d{1,5})\b/g, /pr checkout "?(\d{1,5})/g, /pr#(\d{1,5})/g]

// A run "found no work" only when it ended with NO_REPLY and changed nothing on the way: no file edits, commits, pushes,
// issue/PR writes, messages or stage changes. Runs that report and then end with NO_REPLY (review, QA, triage) did work.
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch'])
const WRITE_RE = /\b(?:git\s+(?:commit|push|merge|rebase|tag)\b|gh\s+(?:issue|pr)\s+(?:create|comment|edit|close|reopen|merge|review|ready|lock)\b|gh\s+(?:label|release)\s+(?:create|edit|delete|upload)\b|gh\s+api\b[^|;&]*(?:-X|--method)\s*(?:POST|PATCH|PUT|DELETE)\b|orca\s+(?:bot\s+(?:reply|item)|orchestration\s+(?:send|reply))\b|(?:verdict|stage|label|open-pr|ship|escalate|gate)\.sh\b)/
/** Whether one tool call changes something outside the run's own context. */
export function writes(name: string, input: string): boolean {
  return WRITE_TOOLS.has(name) || WRITE_RE.test(input)
}
// The first message of Orca's own "Look around" sweep (the bot's Suggestions setting), not a station or a chat.
const LOOK_AROUND = 'Look around: find what is waiting on your owner'

function classify(first: string): { kind: string; project: string; projectPath: string } {
  if (first.includes(LOOK_AROUND)) return { kind: 'lookaround', project: '', projectPath: '' }
  const m = STATION_RE.exec(first)
  if (m) return { kind: 'station:' + m[3], project: m[1], projectPath: m[2] }
  const n = /Nhịp alarm run \((\S+)\)/.exec(first) ?? /Lượt báo động của Nhịp \((\S+)\)/.exec(first)
  if (n) return { kind: 'station:nhip', project: n[1], projectPath: '' }
  return { kind: 'chat', project: '', projectPath: '' }
}

function addRow(rows: Map<string, DayModel>, ms: number, model: string, t: Omit<Tok, 'calls'>): void {
  const day = dayOf(ms)
  const key = day + '|' + model
  let r = rows.get(key)
  if (!r) rows.set(key, (r = { day, model, inp: 0, cw: 0, cr: 0, out: 0, calls: 0 }))
  r.inp += t.inp
  r.cw += t.cw
  r.cr += t.cr
  r.out += t.out
  r.calls += 1
}

function countPrs(line: string, votes: Map<number, number>): void {
  for (const re of PR_RES) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    let guard = 0
    while ((m = re.exec(line)) && guard++ < 50) {
      const n = Number(m[1])
      if (n > 0) votes.set(n, (votes.get(n) ?? 0) + 1)
    }
  }
}
function topVote(votes: Map<number, number>): number {
  let best = 0
  let bestN = 0
  for (const [n, c] of votes) if (c > bestN) ((best = n), (bestN = c))
  return bestN >= 2 ? best : 0
}

function lines(file: string): readline.Interface {
  return readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity })
}

// Harness blocks Claude Code shows the model as attachments, and how they are labelled.
const VISIBLE: Record<string, [Cat, string]> = {
  deferred_tools_delta: ['Harness lists', 'Tool list'],
  mcp_instructions_delta: ['Harness lists', 'MCP instructions'],
  skill_listing: ['Harness lists', 'Skill list'],
  agent_listing_delta: ['Harness lists', 'Agent list'],
  instructions: ['Harness lists', 'Rules files'],
  hook_additional_context: ['Harness lists', 'Hook context'],
  queued_command: ['Prompts', 'Queued messages']
}

function ownOf(content: unknown): Own {
  const o = emptyOwn()
  if (!Array.isArray(content)) return o
  for (const b of content) {
    if (b?.type === 'tool_use') o['Tool calls'] += JSON.stringify(b.input ?? {}).length
    else if (b?.type === 'thinking' || b?.type === 'redacted_thinking') o.Thinking += (typeof b.thinking === 'string' ? b.thinking.length : 0) || 300
    else if (b?.type === 'text' && typeof b.text === 'string') o.Replies += b.text.length
  }
  return o
}

/** One Claude Code transcript. Each model reply is counted once, by message id. */
async function readClaude(file: string, bot: string): Promise<Session | null> {
  const seen = new Map<string, { ms: number; model: string; u: Record<string, number> }>()
  const votes = new Map<number, number>()
  const tools = new Map<string, [string, any]>()
  const at = new Attributor()
  let lastCallId = ''
  let first: string | null = null
  let id = path.basename(file, '.jsonl')
  let last = ''
  let wrote = false
  let ws = ''
  let t0 = 0
  let t1 = 0
  const limits: LimitHit[] = []
  for await (const l of lines(file)) {
    if (!ws) {
      const w = WS_RE.exec(l)
      if (w) ws = w[1]
    }
    let d: any
    try {
      d = JSON.parse(l)
    } catch {
      continue
    }
    if (d.isSidechain) continue
    const ms = d.timestamp ? Date.parse(d.timestamp) : 0
    if (ms) {
      if (!t0) t0 = ms
      t1 = ms
    }
    if (l.includes('limit')) {
      const h = limitOf(l, d, ms)
      if (h) addHit(limits, h)
    }
    if (d.sessionId) id = d.sessionId
    const c = d.message?.content
    if (d.type === 'user') {
      if (l.length < 200_000) countPrs(l, votes)
      if (first === null && !d.isMeta) {
        first = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => x?.text ?? '').join(' ') : ''
      }
      if (typeof c === 'string') at.add('Prompts', 'Messages', c.length)
      else if (Array.isArray(c)) {
        for (const b of c) {
          if (b?.type === 'tool_result') {
            const [name, input] = tools.get(b.tool_use_id) ?? ['?', {}]
            at.add(toolCat(name), toolKey(name, input), chars(b.content))
          } else if (b?.type === 'text' && typeof b.text === 'string') at.add('Prompts', 'Messages', b.text.length)
        }
      }
      continue
    }
    if (d.type === 'attachment') {
      const v = VISIBLE[d.attachment?.type]
      if (v) at.add(v[0], v[1], JSON.stringify(d.attachment).length)
      continue
    }
    if (d.type !== 'assistant') continue
    const m = d.message
    if (Array.isArray(m?.content)) {
      for (const b of m.content) {
        if (b?.type === 'text' && typeof b.text === 'string') last = b.text
        else if (b?.type === 'tool_use') {
          tools.set(b.id, [b.name, b.input ?? {}])
          if (!wrote) wrote = writes(String(b.name ?? ''), typeof b.input?.command === 'string' ? b.input.command : '')
          countPrs(JSON.stringify(b.input ?? '').slice(0, 4000), votes)
        }
      }
    }
    const u = m?.usage
    if (!u || !m.model || m.model === '<synthetic>' || !ms) continue
    const key = m.id ?? d.uuid
    if (!seen.has(key)) {
      seen.set(key, { ms, model: m.model, u })
      at.call(ms, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), u.output_tokens ?? 0, ownOf(m.content), u.cache_read_input_tokens ?? 0)
      lastCallId = key
    } else if (key === lastCallId) {
      seen.get(key)!.u = u
      at.touchLast(u.output_tokens ?? 0, ownOf(m.content))
    }
  }
  if (!seen.size) return null
  const rows = new Map<string, DayModel>()
  for (const { ms, model, u } of seen.values()) {
    addRow(rows, ms, model, {
      inp: u.input_tokens ?? 0,
      cw: u.cache_creation_input_tokens ?? 0,
      cr: u.cache_read_input_tokens ?? 0,
      out: u.output_tokens ?? 0
    })
  }
  const cl = classify(first ?? '')
  return {
    id, bot, prov: 'claude', ...cl, rows: [...rows.values()], noreply: !wrote && last.slice(-200).includes('NO_REPLY'),
    t0, t1, ws, pr: topVote(votes), sub: /[\\/]subagents[\\/]/.test(file), ...at.finish(dayOf), ...(limits.length ? { limits } : {})
  }
}

/** What a Codex tool call ran: the shell command word, or the tool's own name. */
function codexKey(name: string, input: string): [Cat, string] {
  if (name === 'exec' || name === 'shell' || name === 'exec_command') {
    const cmd = /\bcmd\s*:\s*(['"`])([\s\S]*?)(?<!\\)\1/.exec(input) ?? /"(?:cmd|command)"\s*:\s*\[?\s*"((?:[^"\\]|\\.)*)"/.exec(input)
    if (cmd) return ['Shell output', toolKey('Bash', { command: cmd[2] ?? cmd[1] })]
    const t = /tools\.(\w+)/.exec(input)
    if (t && t[1] !== 'exec_command') return ['Other tools', t[1]]
    return ['Shell output', 'script']
  }
  return [toolCat(name), name.slice(0, 40)]
}
function codexText(x: unknown): number {
  return typeof x === 'string' ? x.length : chars(x)
}

/** One Codex session file. Input tokens there include the cached part, so it is split out. */
async function readCodex(file: string): Promise<Session | null> {
  const rows = new Map<string, DayModel>()
  const votes = new Map<number, number>()
  const calls = new Map<string, [Cat, string]>()
  const at = new Attributor()
  let own = emptyOwn()
  let bot = ''
  let id = ''
  let model = '?'
  let first: string | null = null
  let last = ''
  let wrote = false
  let ws = ''
  let t0 = 0
  let t1 = 0
  let n = 0
  for await (const l of lines(file)) {
    n++
    if (n === 1) {
      try {
        const p = JSON.parse(l).payload
        // The bot folder, with either path separator: C:\Users\x\.orca\bots\<bot> on Windows.
        const m = /[\\/]\.orca[\\/]bots[\\/]([^\\/]+)/.exec(p?.cwd ?? '')
        if (!m) return null
        bot = m[1]
        id = p.id
      } catch {
        return null
      }
      continue
    }
    if (!ws) {
      const w = WS_RE.exec(l)
      if (w) ws = w[1]
    }
    const head = l.slice(0, 160)
    if (head.includes('"event_msg"')) {
      if (l.includes('"model"') && l.length < 50_000) {
        const m = /"model":"([^"]+)"/.exec(l)
        if (m) model = m[1]
      }
      if (!l.includes('"AgentMessage"')) continue
      try {
        const it = JSON.parse(l).payload?.item
        if (it?.type === 'AgentMessage') last = (it.content ?? []).map((c: any) => c?.text ?? '').join(' ')
      } catch {
        /* ignore */
      }
      continue
    }
    if (head.includes('"world_state"')) {
      at.add('Harness lists', 'Workspace state', l.length)
      continue
    }
    if (!head.includes('"response_item"') && !head.includes('"token_usage_record"') && !head.includes('"turn_context"')) continue
    let d: any
    try {
      d = JSON.parse(l)
    } catch {
      continue
    }
    const p = d.payload ?? {}
    if (d.type === 'turn_context') {
      if (typeof p.model === 'string') model = p.model
      continue
    }
    if (d.type === 'token_usage_record') {
      const u = p.usage ?? {}
      const ms = Date.parse(d.timestamp)
      if (!t0) t0 = ms
      t1 = ms
      const cached = u.cached_input_tokens ?? 0
      const t = { inp: (u.input_tokens ?? 0) - cached, cw: u.cache_write_input_tokens ?? 0, cr: cached, out: u.output_tokens ?? 0 }
      addRow(rows, ms, model, t)
      at.call(ms, t.inp + t.cw + t.cr, t.out, own, t.cr)
      own = emptyOwn()
      continue
    }
    switch (p.type) {
      case 'custom_tool_call':
      case 'function_call': {
        const input = String(p.input ?? p.arguments ?? '')
        own['Tool calls'] += input.length
        calls.set(p.call_id, codexKey(String(p.name ?? ''), input))
        if (!wrote) wrote = writes(String(p.name ?? ''), input.length < 20_000 ? input : input.slice(0, 20_000))
        if (input.length < 20_000) countPrs(input, votes)
        break
      }
      case 'custom_tool_call_output':
      case 'function_call_output': {
        const [cat, key] = calls.get(p.call_id) ?? ['Other tools', '?']
        const o = p.output
        at.add(cat, key, typeof o === 'object' && o && !Array.isArray(o) ? codexText(o.content ?? o.output ?? JSON.stringify(o)) : codexText(o))
        break
      }
      case 'reasoning':
        own.Thinking += (Array.isArray(p.summary) ? chars(p.summary) : 0) || 300
        break
      case 'message': {
        const size = chars(p.content)
        if (p.role === 'assistant') own.Replies += size
        else if (p.role === 'user') {
          if (first === null) {
            const text = (p.content ?? []).map((c: any) => c?.text ?? '').join(' ')
            if (text.includes('Station:') || text.includes('Nhịp') || text.includes(LOOK_AROUND)) first = text
          }
          at.add('Prompts', 'Messages', size)
        } else at.add('Harness lists', 'Developer notes', size)
        break
      }
      case 'additional_tools':
        at.add('Harness lists', 'Tool list', JSON.stringify(p.tools ?? []).length)
        break
    }
  }
  if (!rows.size) return null
  const c = classify(first ?? '')
  return { id, bot, prov: 'codex', ...c, rows: [...rows.values()], noreply: !wrote && last.slice(-200).includes('NO_REPLY'), t0, t1, ws, pr: topVote(votes), sub: false, ...at.finish(dayOf) }
}

/** A bot folder in a working folder, with either path separator: `<home>/.orca/bots/<bot>`. */
export function botOfCwd(cwd: unknown): string {
  const m = /[\\/]\.orca[\\/]bots[\\/]([^\\/]+)/.exec(typeof cwd === 'string' ? cwd : '')
  return m ? m[1] : ''
}

// omp tool names, as the Claude Code tools they match; anything else keeps its own name.
const OMP_TOOLS: Record<string, string> = {
  bash: 'Bash', read: 'Read', edit: 'Edit', write: 'Write', grep: 'Grep', glob: 'Glob',
  web_search: 'WebSearch', web_fetch: 'WebFetch', fetch: 'WebFetch', task: 'Task', skill: 'Skill'
}
function ompTool(name: string, args: any): [string, any] {
  const n = OMP_TOOLS[name] ?? name
  return [n, n === 'Read' ? { file_path: args?.path ?? args?.file_path } : (args ?? {})]
}

/**
 * One omp session file (~/.omp/agent/sessions/<folder>/<time>_<id>.jsonl). Each model reply is counted once,
 * by response id. Side calls omp makes for itself (model_usage lines, e.g. job captions) are not counted,
 * like Claude Code side tasks.
 */
async function readOmp(file: string, folderBot: string): Promise<Session | null> {
  const seen = new Map<string, { ms: number; model: string; u: Record<string, number> }>()
  const votes = new Map<number, number>()
  const tools = new Map<string, [string, any]>()
  const at = new Attributor()
  let lastCallId = ''
  let wrote = false
  let bot = folderBot
  let id = path.basename(file, '.jsonl')
  let model = '?'
  let first: string | null = null
  let last = ''
  let ws = ''
  let t0 = 0
  let t1 = 0
  let lineNo = 0
  for await (const l of lines(file)) {
    lineNo++
    if (!ws) {
      const w = WS_RE.exec(l)
      if (w) ws = w[1]
    }
    let d: any
    try {
      d = JSON.parse(l)
    } catch {
      continue
    }
    const ms = d.timestamp ? Date.parse(d.timestamp) : 0
    if (ms) {
      if (!t0) t0 = ms
      t1 = ms
    }
    switch (d.type) {
      case 'session':
        if (typeof d.id === 'string') id = d.id
        bot = botOfCwd(d.cwd) || bot
        continue
      case 'model_change':
        if (typeof d.model === 'string') model = d.model.replace(/^[\w-]+\//, '')
        continue
      case 'custom':
        if (d.customType === 'date-cwd-reminder') at.add('Harness lists', 'Reminders', String(d.data?.reminder ?? '').length)
        continue
      case 'custom_message':
        at.add('Harness lists', String(d.customType ?? 'Notices').slice(0, 40), typeof d.content === 'string' ? d.content.length : chars(d.content))
        continue
      case 'message':
        break
      default:
        continue
    }
    const m = d.message ?? {}
    const c = m.content
    if (m.role === 'user') {
      if (l.length < 200_000) countPrs(l, votes)
      if (first === null) first = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => x?.text ?? '').join(' ') : ''
      at.add('Prompts', 'Messages', chars(c))
      continue
    }
    if (m.role === 'fileMention') {
      for (const f of Array.isArray(m.files) ? m.files : []) at.add('File reads', baseName(String(f?.path ?? '')) || 'Mention', String(f?.content ?? '').length)
      continue
    }
    if (m.role === 'toolResult') {
      const [name, input] = tools.get(m.toolCallId) ?? ompTool(String(m.toolName ?? '?'), {})
      at.add(toolCat(name), toolKey(name, input), chars(c))
      continue
    }
    if (m.role !== 'assistant') {
      at.add('Harness lists', 'Notices', chars(c))
      continue
    }
    const own = emptyOwn()
    if (Array.isArray(c)) {
      for (const b of c) {
        if (b?.type === 'text' && typeof b.text === 'string') {
          last = b.text
          own.Replies += b.text.length
        } else if (b?.type === 'thinking') own.Thinking += (typeof b.thinking === 'string' ? b.thinking.length : 0) || 300
        else if (b?.type === 'toolCall') {
          const input = JSON.stringify(b.arguments ?? {})
          own['Tool calls'] += input.length
          const [name, args] = ompTool(String(b.name ?? ''), b.arguments)
          tools.set(b.id, [name, args])
          if (!wrote) wrote = writes(name, typeof args?.command === 'string' ? args.command : '')
          countPrs(input.slice(0, 4000), votes)
        }
      }
    }
    const u = m.usage
    if (!u || !ms) continue
    const key = m.responseId ?? d.id
    const mdl = typeof m.model === 'string' ? m.model : model
    const ctx = (u.input ?? 0) + (u.cacheWrite ?? 0) + (u.cacheRead ?? 0)
    if (!seen.has(key)) {
      seen.set(key, { ms, model: mdl, u })
      at.call(ms, ctx, u.output ?? 0, own)
      lastCallId = key
    } else if (key === lastCallId) {
      seen.get(key)!.u = u
      at.touchLast(u.output ?? 0, own)
    }
  }
  if (!seen.size) return null
  const rows = new Map<string, DayModel>()
  for (const { ms, model, u } of seen.values()) {
    addRow(rows, ms, model, { inp: u.input ?? 0, cw: u.cacheWrite ?? 0, cr: u.cacheRead ?? 0, out: u.output ?? 0 })
  }
  return {
    id, bot, prov: 'omp', ...classify(first ?? ''), rows: [...rows.values()], noreply: !wrote && last.slice(-200).includes('NO_REPLY'),
    t0, t1, ws, pr: topVote(votes), sub: false, ...at.finish(dayOf)
  }
}

function sameDir(a: string, b: string): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p).replace(/[\\/]+$/, '')
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return norm(a) === norm(b)
}

function piProjectOfCwd(cwd: string, home: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, '')
  if (!trimmed || /^[A-Za-z]:$/.test(trimmed)) return ''
  if (sameDir(trimmed, home)) return ''
  if (/[\\/]\.orca[\\/](?:threads|bots)(?:[\\/]|$)/.test(trimmed)) return ''
  return baseName(trimmed)
}

/**
 * One Pi session file (~/.pi/agent/sessions/<encoded-cwd>/<time>_<id>.jsonl).
 * Includes all local sessions (Orca bots, Orca threads, and project workspaces) and preserves `provider/model` naming.
 */
async function readPi(file: string, folderBot: string, home: string): Promise<Session | null> {
  const seen = new Map<string, { ms: number; model: string; u: Record<string, number> }>()
  const votes = new Map<number, number>()
  const tools = new Map<string, [string, any]>()
  const at = new Attributor()
  let lastCallId = ''
  let wrote = false
  let bot = folderBot || 'pi'
  let cwd = ''
  let id = path.basename(file, '.jsonl')
  let activeProvider = ''
  let activeModel = ''
  let first: string | null = null
  let last = ''
  let ws = ''
  let t0 = 0
  let t1 = 0
  let lineNo = 0
  for await (const l of lines(file)) {
    lineNo++
    if (!ws) {
      const w = WS_RE.exec(l)
      if (w) ws = w[1]
    }
    let d: any
    try {
      d = JSON.parse(l)
    } catch {
      continue
    }
    const rawMs = d.timestamp ? Date.parse(d.timestamp) : typeof d.message?.timestamp === 'number' ? d.message.timestamp : 0
    const ms = Number.isFinite(rawMs) && rawMs > 0 ? rawMs : 0
    if (ms) {
      if (!t0) t0 = ms
      t1 = ms
    }
    switch (d.type) {
      case 'session':
        if (typeof d.id === 'string' && d.id) id = d.id
        if (typeof d.cwd === 'string' && d.cwd.trim()) {
          cwd = d.cwd
          bot = botOfCwd(d.cwd) || 'pi'
        }
        continue
      case 'model_change':
        if (typeof d.provider === 'string' && d.provider.trim()) activeProvider = d.provider.trim()
        if (typeof d.modelId === 'string' && d.modelId.trim()) activeModel = d.modelId.trim()
        else if (typeof d.model === 'string' && d.model.trim()) activeModel = d.model.trim()
        continue
      case 'custom':
        if (d.customType === 'date-cwd-reminder') at.add('Harness lists', 'Reminders', String(d.data?.reminder ?? '').length)
        continue
      case 'custom_message':
        at.add('Harness lists', String(d.customType ?? 'Notices').slice(0, 40), typeof d.content === 'string' ? d.content.length : chars(d.content))
        continue
      case 'compaction':
        continue
      case 'message':
        break
      default:
        continue
    }
    const m = d.message ?? {}
    const c = m.content
    if (m.role === 'system') continue
    if (m.role === 'user') {
      if (l.length < 200_000) countPrs(l, votes)
      if (first === null) first = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => x?.text ?? '').join(' ') : ''
      at.add('Prompts', 'Messages', chars(c))
      continue
    }
    if (m.role === 'fileMention') {
      for (const f of Array.isArray(m.files) ? m.files : []) at.add('File reads', baseName(String(f?.path ?? '')) || 'Mention', String(f?.content ?? '').length)
      continue
    }
    if (m.role === 'toolResult') {
      const [name, input] = tools.get(m.toolCallId) ?? ompTool(String(m.toolName ?? '?'), {})
      at.add(toolCat(name), toolKey(name, input), chars(c))
      continue
    }
    if (m.role !== 'assistant') {
      at.add('Harness lists', 'Notices', chars(c))
      continue
    }
    const own = emptyOwn()
    if (Array.isArray(c)) {
      for (const b of c) {
        if (b?.type === 'text' && typeof b.text === 'string') {
          last = b.text
          own.Replies += b.text.length
        } else if (b?.type === 'thinking') own.Thinking += (typeof b.thinking === 'string' ? b.thinking.length : 0) || 300
        else if (b?.type === 'toolCall') {
          const input = JSON.stringify(b.arguments ?? {})
          own['Tool calls'] += input.length
          const [name, args] = ompTool(String(b.name ?? ''), b.arguments)
          tools.set(b.id, [name, args])
          if (!wrote) wrote = writes(name, typeof args?.command === 'string' ? args.command : '')
          countPrs(input.slice(0, 4000), votes)
        }
      }
    }
    const u = m.usage
    if (!u || !ms) continue
    const inp = u.input ?? 0
    const cw = u.cacheWrite ?? 0
    const cr = u.cacheRead ?? 0
    const out = u.output ?? 0
    const ctx = inp + cw + cr
    if (ctx + out <= 0) continue
    const key = m.responseId ?? d.id ?? `#${lineNo}`
    const provName = typeof m.provider === 'string' && m.provider.trim() ? m.provider.trim() : activeProvider
    const rawModel = typeof m.model === 'string' && m.model.trim() ? m.model.trim() : activeModel
    const mdl = provName && rawModel && !rawModel.includes('/') ? `${provName}/${rawModel}` : rawModel || provName || '?'
    if (!seen.has(key)) {
      seen.set(key, { ms, model: mdl, u })
      at.call(ms, ctx, out, own, cr)
      lastCallId = key
    } else if (key === lastCallId) {
      seen.get(key)!.u = u
      at.touchLast(out, own)
    }
  }
  if (!seen.size) return null
  const rows = new Map<string, DayModel>()
  for (const { ms, model, u } of seen.values()) {
    addRow(rows, ms, model, { inp: u.input ?? 0, cw: u.cacheWrite ?? 0, cr: u.cacheRead ?? 0, out: u.output ?? 0 })
  }
  const cl = classify(first ?? '')
  if (!cl.project && bot === 'pi' && cwd) cl.project = piProjectOfCwd(cwd, home)
  return {
    id, bot, prov: 'pi', ...cl, rows: [...rows.values()], noreply: !wrote && last.slice(-200).includes('NO_REPLY'),
    t0, t1, ws, pr: topVote(votes), sub: false, ...at.finish(dayOf)
  }
}

function fileUriToPath(uri: string): string {
  if (!uri.startsWith('file://')) return uri
  let s = uri.slice('file://'.length)
  try {
    s = decodeURIComponent(s)
  } catch {
    /* keep raw */
  }
  if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1)
  return s
}

function agyBotOfUris(raw: unknown): string {
  let uris: unknown = raw
  if (typeof raw === 'string') {
    try {
      uris = JSON.parse(raw)
    } catch {
      return ''
    }
  }
  if (!Array.isArray(uris)) return ''
  for (const u of uris) {
    const bot = botOfCwd(fileUriToPath(String(u ?? '')))
    if (bot) return bot
  }
  return ''
}

function unwrapAgyArg(v: unknown): string {
  if (typeof v !== 'string') return v == null ? '' : String(v)
  try {
    const parsed = JSON.parse(v)
    return typeof parsed === 'string' ? parsed : v
  } catch {
    return v
  }
}

function agyTool(name: string, args: Record<string, unknown>): [string, any] {
  switch (name) {
    case 'run_command':
      return ['Bash', { command: unwrapAgyArg(args.CommandLine ?? args.command) }]
    case 'read_file':
      return ['Read', { file_path: unwrapAgyArg(args.Path ?? args.file_path) }]
    case 'edit_file':
      return ['Edit', {}]
    case 'write_file':
      return ['Write', {}]
    case 'search_web':
      return ['WebSearch', {}]
    case 'invoke_subagent':
      return ['Agent', {}]
    case 'call_mcp_tool': {
      const srv = unwrapAgyArg(args.ServerName)
      const tool = unwrapAgyArg(args.ToolName)
      return [srv || tool ? `mcp__${srv || 'mcp'}__${tool || 'tool'}` : 'mcp__mcp', {}]
    }
    default:
      return [name || '?', {}]
  }
}

/** One Antigravity transcript (`brain/<id>/.system_generated/logs/transcript.jsonl`). */
async function readAntigravity(file: string, bot: string, sub: boolean, convId?: string): Promise<Session | null> {
  const rows = new Map<string, DayModel>()
  const seen = new Set<number>()
  const votes = new Map<number, number>()
  const queue: [string, any][] = []
  const at = new Attributor()
  let first: string | null = null
  let last = ''
  let wrote = false
  let ws = ''
  let t0 = 0
  let t1 = 0
  let lastModel = 'antigravity'
  for await (const l of lines(file)) {
    if (!ws) {
      const w = WS_RE.exec(l)
      if (w) ws = w[1]
    }
    let d: any
    try {
      d = JSON.parse(l)
    } catch {
      continue
    }
    const ms = d.created_at ? Date.parse(d.created_at) : 0
    if (Number.isFinite(ms) && ms > 0) {
      if (!t0) t0 = ms
      t1 = ms
    }
    switch (d.type) {
      case 'USER_INPUT': {
        const content = typeof d.content === 'string' ? d.content : ''
        if (l.length < 200_000) countPrs(l, votes)
        if (first === null) first = content
        at.add('Prompts', 'Messages', content.length)
        break
      }
      case 'PLANNER_RESPONSE': {
        if (typeof d.step_index === 'number' && seen.has(d.step_index)) continue
        const inp = d.input_tokens
        const cr = d.cache_read_tokens ?? 0
        const out = d.output_tokens
        if (!Number.isFinite(ms) || ms <= 0 || typeof inp !== 'number' || typeof cr !== 'number' || typeof out !== 'number') continue
        if (typeof d.step_index === 'number') seen.add(d.step_index)
        const model = typeof d.model === 'string' && d.model ? d.model : lastModel
        lastModel = model
        const own = emptyOwn()
        if (typeof d.content === 'string' && d.content.length) {
          own.Replies += d.content.length
          last = d.content
        }
        if (typeof d.thinking === 'string' && d.thinking.length) own.Thinking += d.thinking.length
        if (Array.isArray(d.tool_calls)) {
          for (const tc of d.tool_calls) {
            const argsObj = tc?.args && typeof tc.args === 'object' ? (tc.args as Record<string, unknown>) : {}
            own['Tool calls'] += JSON.stringify(argsObj).length
            const [name, input] = agyTool(String(tc?.name ?? ''), argsObj)
            queue.push([name, input])
            const cmd = typeof input?.command === 'string' ? input.command : ''
            if (!wrote) wrote = writes(name, cmd)
            countPrs(cmd ? cmd.slice(0, 4000) : JSON.stringify(argsObj).slice(0, 4000), votes)
          }
        }
        const ctx = inp + cr
        addRow(rows, ms, model, { inp, cw: 0, cr, out })
        at.call(ms, ctx, out, own, cr)
        break
      }
      case 'GENERIC': {
        const [name, input] = queue.shift() ?? ['?', {}]
        const len = typeof d.content === 'string' ? d.content.length : chars(d.content)
        at.add(toolCat(name), toolKey(name, input), len)
        break
      }
      case 'CHECKPOINT': {
        const inp = d.input_tokens
        const cr = typeof d.cache_read_tokens === 'number' ? d.cache_read_tokens : 0
        const out = d.output_tokens
        if (!Number.isFinite(ms) || ms <= 0 || typeof inp !== 'number' || typeof out !== 'number') continue
        const model = typeof d.model === 'string' && d.model ? d.model : lastModel
        lastModel = model
        const own = emptyOwn()
        if (typeof d.content === 'string' && d.content.length) own.Replies = d.content.length
        addRow(rows, ms, model, { inp, cw: 0, cr, out })
        at.call(ms, inp + cr, out, own, cr)
        break
      }
      case 'SYSTEM_MESSAGE': {
        const len = typeof d.content === 'string' ? d.content.length : chars(d.content)
        at.add('Harness lists', 'System messages', len)
        break
      }
      case 'ERROR_MESSAGE':
      default:
        break
    }
  }
  if (!rows.size) return null
  const id = convId || path.basename(path.dirname(path.dirname(path.dirname(file)))) || path.basename(file, '.jsonl')
  return {
    id, bot, prov: 'antigravity', ...classify(first ?? ''), rows: [...rows.values()], noreply: !wrote && last.slice(-200).includes('NO_REPLY'),
    t0, t1, ws, pr: topVote(votes), sub, ...at.finish(dayOf)
  }
}

function walk(dir: string, out: string[], sinceMs: number): void {
  let ents: fs.Dirent[]
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out, sinceMs)
    else if (e.name.endsWith('.jsonl')) {
      try {
        if (fs.statSync(p).mtimeMs >= sinceMs) out.push(p)
      } catch {
        /* gone */
      }
    }
  }
}

function loadCache(): Cache {
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) as Cache
    if (c.v === CACHE_VERSION) return c
  } catch {
    /* first run */
  }
  return { v: CACHE_VERSION, files: {} }
}
/** Cache files of older versions in `names`: `cache-v<N>.json` with a lower N, and the unversioned `cache.json`. */
export function olderCaches(names: string[], version: number = CACHE_VERSION): string[] {
  return names.filter((n) => {
    const m = /^cache(?:-v(\d+))?\.json(?:\.tmp)?$/.exec(n)
    return m !== null && (m[1] === undefined || Number(m[1]) < version)
  })
}
/** Writes a file in the state folder through a temporary file, so a reader never sees half of it. */
export function writeState(file: string, text: string): void {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}
function saveCache(c: Cache): void {
  const fresh = !fs.existsSync(CACHE_FILE)
  writeState(CACHE_FILE, JSON.stringify(c))
  if (!fresh) return
  // A new cache file: the older ones will not be read again.
  for (const n of olderCaches(fs.readdirSync(STATE_DIR))) fs.rmSync(path.join(STATE_DIR, n), { force: true })
}

export type ScanResult = { sessions: Session[]; scanned: number; reused: number; ms: number }

/** Another home folder whose transcripts count too, e.g. a WSL distro's home seen from Windows. Its bots get `@<host>`. */
export type Root = { home: string; host: string }

/** Distro names in `wsl.exe --list --running --quiet` output (UTF-16 on Windows). */
export function parseWslList(out: Buffer | string): string[] {
  const text = typeof out === 'string' ? out : out.includes(0) ? out.toString('utf16le') : out.toString('utf8')
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\0/g, '').trim())
    .filter((l) => /^[\w.-]+$/.test(l))
}

let wslSeen: { at: number; list: string[] } | null = null
/** WSL distros that are running now. Asking does not start one; a stopped distro is never touched. */
function runningDistros(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([])
  if (wslSeen && Date.now() - wslSeen.at < 60_000) return Promise.resolve(wslSeen.list)
  return new Promise((resolve) => {
    execFile('wsl.exe', ['--list', '--running', '--quiet'], { encoding: 'buffer', timeout: 5000, windowsHide: true }, (err, out) => {
      const list = err ? [] : parseWslList(out)
      wslSeen = { at: Date.now(), list }
      resolve(list)
    })
  })
}

/** How WSL is reached: the running distros and a distro's root folder. Tests replace both. */
export const wsl = {
  running: runningDistros,
  root: (distro: string): string => `\\\\wsl.localhost\\${distro}`
}

/**
 * Extra homes to scan: each running WSL distro's users (through \\wsl.localhost) and the folders in
 * BOT_METRICS_EXTRA_HOMES (`path` or `host=path`, separated like PATH). A home without transcripts is skipped.
 */
export async function extraRoots(): Promise<Root[]> {
  const roots: Root[] = []
  for (const e of (process.env.BOT_METRICS_EXTRA_HOMES ?? '').split(path.delimiter)) {
    const t = e.trim()
    if (!t) continue
    const m = /^([\w.-]+)=(.+)$/.exec(t)
    roots.push(m ? { host: m[1], home: m[2] } : { host: path.basename(t) || t, home: t })
  }
  for (const d of process.env.BOT_METRICS_WSL === '0' ? [] : await wsl.running()) {
    const base = wsl.root(d)
    let users: string[] = []
    try {
      users = fs.readdirSync(path.join(base, 'home')).map((u) => path.join(base, 'home', u))
    } catch {
      /* no /home */
    }
    for (const home of [...users, path.join(base, 'root')]) {
      if (
        fs.existsSync(path.join(home, '.claude', 'projects')) ||
        fs.existsSync(path.join(home, '.config', 'orca', 'agy-sessions')) ||
        fs.existsSync(path.join(home, '.gemini', 'antigravity-cli')) ||
        fs.existsSync(path.join(home, '.pi', 'agent', 'sessions'))
      ) roots.push({ home, host: d })
    }
  }
  return roots
}

// A bot's Claude Code folder: <home path>--orca-bots-<bot>, or the scratchpad of one of its sessions.
const CLAUDE_BOT_RE = /--orca-bots-(.+?)(?:-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-scratchpad)?$/

type Source = { file: string; bot: string; host: string; home: string; prov: Session['prov']; sub?: boolean; id?: string }

function agySessionDirs(home: string): string[] {
  const realHome = home === os.homedir()
  const agyRoots = [
    path.join(home, 'AppData', 'Roaming', 'orca', 'agy-sessions'),
    ...(realHome && process.env.APPDATA ? [path.join(process.env.APPDATA, 'orca', 'agy-sessions')] : []),
    path.join(home, 'Library', 'Application Support', 'orca', 'agy-sessions'),
    path.join(home, '.config', 'orca', 'agy-sessions'),
    ...(realHome && process.env.XDG_CONFIG_HOME ? [path.join(process.env.XDG_CONFIG_HOME, 'orca', 'agy-sessions')] : [])
  ]
  const seen = new Set<string>()
  const dirs: string[] = []
  const addDir = (d: string) => {
    const key = process.platform === 'win32' ? path.resolve(d).toLowerCase() : path.resolve(d)
    if (seen.has(key)) return
    seen.add(key)
    dirs.push(d)
  }
  for (const root of agyRoots) {
    let ents: fs.Dirent[]
    try {
      ents = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of ents) if (e.isDirectory()) addDir(path.join(root, e.name))
  }
  const cliRoot = path.join(home, '.gemini', 'antigravity-cli')
  if (fs.existsSync(cliRoot)) addDir(cliRoot)
  return dirs
}

/** The transcript files of one home changed since `since`. */
function sources(home: string, host: string, since: number): Source[] {
  const files: Source[] = []
  const claudeRoot = path.join(home, '.claude', 'projects')
  let dirs: string[] = []
  try {
    dirs = fs.readdirSync(claudeRoot)
  } catch {
    /* no Claude transcripts */
  }
  for (const d of dirs) {
    const m = CLAUDE_BOT_RE.exec(d)
    if (!m) continue
    const list: string[] = []
    walk(path.join(claudeRoot, d), list, since)
    for (const f of list) files.push({ file: f, bot: m[1], host, home, prov: 'claude' })
  }
  const codex: string[] = []
  walk(path.join(home, '.codex', 'sessions'), codex, since)
  for (const f of codex) files.push({ file: f, bot: '', host, home, prov: 'codex' })
  // omp: one folder per working folder (`-.orca-bots-<bot>` for ~/.orca/bots/<bot>), session files at its top.
  const ompRoot = path.join(home, '.omp', 'agent', 'sessions')
  let omp: string[] = []
  try {
    omp = fs.readdirSync(ompRoot)
  } catch {
    /* no omp sessions */
  }
  for (const d of omp) {
    const m = /orca-bots-(.+)$/.exec(d)
    if (!m) continue
    let names: string[] = []
    try {
      names = fs.readdirSync(path.join(ompRoot, d))
    } catch {
      continue
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue
      const f = path.join(ompRoot, d, n)
      try {
        if (fs.statSync(f).mtimeMs >= since) files.push({ file: f, bot: m[1], host, home, prov: 'omp' })
      } catch {
        /* gone */
      }
    }
  }
  // Pi: all local sessions under ~/.pi/agent/sessions/<encoded-cwd>/*.jsonl (bots, Orca threads, and workspaces).
  const piRoot = path.join(home, '.pi', 'agent', 'sessions')
  let piDirs: fs.Dirent[] = []
  try {
    piDirs = fs.readdirSync(piRoot, { withFileTypes: true })
  } catch {
    /* no Pi sessions */
  }
  for (const d of piDirs) {
    if (!d.isDirectory()) continue
    const m = /-\.orca-bots-(.+?)(?:--)?$/.exec(d.name)
    const folderBot = m ? m[1] : ''
    let names: string[] = []
    try {
      names = fs.readdirSync(path.join(piRoot, d.name))
    } catch {
      continue
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue
      const f = path.join(piRoot, d.name, n)
      try {
        if (fs.statSync(f).mtimeMs >= since) files.push({ file: f, bot: folderBot, host, home, prov: 'pi' })
      } catch {
        /* gone */
      }
    }
  }
  // Antigravity: Orca agy-sessions/<hash>/ and ~/.gemini/antigravity-cli/, attributed via conversation_summaries.db.
  for (const dir of agySessionDirs(home)) {
    const dbPath = path.join(dir, 'conversation_summaries.db')
    if (!fs.existsSync(dbPath)) continue
    let db: DatabaseSync | null = null
    let rows: Record<string, unknown>[] = []
    try {
      db = new DatabaseSync(dbPath, { readOnly: true })
      rows = db
        .prepare('SELECT conversation_id, workspace_uris, parent_conversation_id, nesting_depth FROM conversation_summaries')
        .all() as Record<string, unknown>[]
    } catch {
      continue
    } finally {
      try {
        db?.close()
      } catch {
        /* ignore */
      }
    }
    for (const r of rows) {
      const bot = agyBotOfUris(r.workspace_uris)
      if (!bot) continue
      const cid = String(r.conversation_id ?? '')
      if (!cid) continue
      const f = path.join(dir, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl')
      try {
        if (fs.statSync(f).mtimeMs >= since) {
          const sub = Boolean(r.parent_conversation_id) || Number(r.nesting_depth) > 0
          files.push({ file: f, bot, host, home, prov: 'antigravity', sub, id: cid })
        }
      } catch {
        /* gone */
      }
    }
  }
  return files
}

/** Where a scan is: the sessions read so far, out of how many files. */
export type Progress = { sessions: Session[]; done: number; total: number; reused: number; ms: number }

/**
 * Scans transcripts changed in the last `days` days, in `home` and the extra roots (by default only for
 * the real home, not one set by BOT_METRICS_HOME: see extraRoots). A file is re-read only when its size or time changed.
 * `onProgress` gets the sessions read so far about once a second, so a slow first scan can be shown as it goes.
 */
export async function scan(
  days: number,
  home: string = HOME,
  shouldStop?: () => boolean,
  extra?: Root[],
  onProgress?: (p: Progress) => void
): Promise<ScanResult> {
  const started = Date.now()
  const since = started - days * 86_400_000
  const cache = home === HOME ? loadCache() : { v: CACHE_VERSION, files: {} }
  const files = sources(home, '', since)
  for (const r of extra ?? (home === HOME && !process.env.BOT_METRICS_HOME ? await extraRoots() : [])) {
    await new Promise((resolve) => setImmediate(resolve)) // listing another home can be slow: let the worker answer meanwhile
    files.push(...sources(r.home, r.host, since))
  }

  const next: Cache = { v: CACHE_VERSION, files: {} }
  const sessions: Session[] = []
  let scanned = 0
  let reused = 0
  let dirty = 0
  let told = Date.now()
  for (const { file, bot, host, home: rootHome, prov, sub, id } of files) {
    if (shouldStop?.()) break
    if (onProgress && Date.now() - told >= 1000) {
      told = Date.now()
      onProgress({ sessions: sessions.slice(), done: scanned + reused, total: files.length, reused, ms: told - started })
      await new Promise((resolve) => setImmediate(resolve))
    }
    let st: fs.Stats
    try {
      st = fs.statSync(file)
    } catch {
      continue
    }
    const old = cache.files[file]
    let entry: FileEntry
    if (old && old.size === st.size && old.mtime === st.mtimeMs) {
      entry = old
      reused++
    } else {
      let s: Session | null = null
      try {
        s =
          prov === 'codex'
            ? await readCodex(file)
            : prov === 'omp'
              ? await readOmp(file, bot)
              : prov === 'antigravity'
                ? await readAntigravity(file, bot, Boolean(sub), id)
                : prov === 'pi'
                  ? await readPi(file, bot, rootHome)
                  : await readClaude(file, bot)
      } catch {
        s = null
      }
      if (s && host) s.bot += '@' + host
      entry = { size: st.size, mtime: st.mtimeMs, session: s }
      scanned++
      dirty++
    }
    next.files[file] = entry
    if (entry.session) sessions.push(entry.session)
    if (dirty >= 100 && home === HOME) {
      saveCache({ v: CACHE_VERSION, files: { ...cache.files, ...next.files } })
      dirty = 0
    }
  }
  if (home === HOME) saveCache(next)
  return { sessions, scanned, reused, ms: Date.now() - started }
}

/** Reads a project's run log (`<repo>/.git/factory/runs.jsonl`, the bot run log standard; older lines too). */
export function readRuns(projectPath: string): Run[] {
  try {
    return readLog(fs.readFileSync(path.join(projectPath, '.git', 'factory', 'runs.jsonl'), 'utf8')).runs
  } catch {
    return []
  }
}
