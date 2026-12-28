// A made-up home folder for tests: one Claude review run, one Codex QA run that found no work,
// and a factory run log. Sizes are tiny on purpose; the numbers are easy to check by hand.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function makeHome(now: number, ws = 'bot-reviewer-20261130T101045'): { home: string; project: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-metrics-'))
  const project = path.join(home, 'demo')
  const iso = (ms: number) => new Date(ms).toISOString()
  const t = now - 3_600_000
  const prompt = `Project: demo (${project}, GitHub o/demo). Station: reviewer. Follow ${project}/factory/RUN.md.`
  const claude = [
    { type: 'user', timestamp: iso(t), sessionId: 's-claude', message: { content: prompt } },
    { type: 'assistant', timestamp: iso(t + 1000), sessionId: 's-claude', message: { id: 'm1', model: 'claude-fable-5-2', usage: { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 90 }, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: `cd ${project}-wt/${ws} && factory/bin/verdict.sh 7 review pass r.md` } }] } },
    // The same reply written twice (as transcripts do while streaming): must count once.
    { type: 'assistant', timestamp: iso(t + 1000), sessionId: 's-claude', message: { id: 'm1', model: 'claude-fable-5-2', usage: { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 90 }, content: [{ type: 'text', text: 'working' }] } },
    // The tool's output and a harness list arrive before the next call; they share its context growth.
    { type: 'user', timestamp: iso(t + 1500), sessionId: 's-claude', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(300) }] } },
    { type: 'attachment', timestamp: iso(t + 1500), sessionId: 's-claude', attachment: { type: 'deferred_tools_delta', added: ['y'.repeat(60)] } },
    // A side task (subagent) line in the main file: never counted.
    { type: 'assistant', isSidechain: true, timestamp: iso(t + 1600), sessionId: 's-claude', message: { id: 'side', model: 'claude-fable-5-2', usage: { input_tokens: 9, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 9 }, content: [] } },
    { type: 'assistant', timestamp: iso(t + 2000), sessionId: 's-claude', message: { id: 'm2', model: 'claude-fable-5-2', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 6200, output_tokens: 100 }, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'gh pr view 7; factory/bin/verdict.sh 7 review pass r.md' } }, { type: 'text', text: 'Reviewed PR #7.' }] } }
  ]
  const cdir = path.join(home, '.claude', 'projects', '-Users-x--orca-bots-gilfoyle')
  fs.mkdirSync(cdir, { recursive: true })
  fs.writeFileSync(path.join(cdir, 's-claude.jsonl'), claude.map((x) => JSON.stringify(x)).join('\n') + '\n')

  const qaPrompt = `Project: demo (${project}, GitHub o/demo). Station: qa. Follow ${project}/factory/RUN.md.`
  const codex = [
    { timestamp: iso(t), type: 'session_meta', payload: { id: 's-codex', cwd: path.join(home, '.orca', 'bots', 'big-head') } },
    { timestamp: iso(t), type: 'turn_context', payload: { model: 'gpt-6.2-sol' } },
    { timestamp: iso(t), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: qaPrompt }] } },
    { timestamp: iso(t + 400), type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: "text((await tools.exec_command({cmd:'cd /x && gh pr view 7 --json body'})).output)" } },
    { timestamp: iso(t + 500), type: 'token_usage_record', payload: { usage: { input_tokens: 3000, cached_input_tokens: 2000, cache_write_input_tokens: 0, output_tokens: 50 } } },
    { timestamp: iso(t + 600), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'z'.repeat(800) }] } },
    { timestamp: iso(t + 800), type: 'token_usage_record', payload: { usage: { input_tokens: 3500, cached_input_tokens: 3000, cache_write_input_tokens: 0, output_tokens: 20 } } },
    { timestamp: iso(t + 900), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'No work. NO_REPLY' }] } } }
  ]
  const xdir = path.join(home, '.codex', 'sessions', '2026', '11', '30')
  fs.mkdirSync(xdir, { recursive: true })
  fs.writeFileSync(path.join(xdir, 'rollout-s-codex.jsonl'), codex.map((x) => JSON.stringify(x)).join('\n') + '\n')

  const runs = [
    { time: iso(t - 7_200_000), station: 'builder-opus', ref: 'pr#7', result: 'opened' },
    { time: iso(t - 3_600_000), station: 'review', ref: 'pr#7', result: 'changes' },
    { time: iso(t + 2500), station: 'review', ref: 'pr#7', result: 'pass', ws },
    { time: iso(t + 3000), station: 'shipper', ref: 'pr#7', result: 'merged' }
  ]
  fs.mkdirSync(path.join(project, '.git', 'factory'), { recursive: true })
  fs.writeFileSync(path.join(project, '.git', 'factory', 'runs.jsonl'), runs.map((x) => JSON.stringify(x)).join('\n') + '\n')
  return { home, project }
}

/** An omp session of a Windows bot (backslash working folder) that found no work, as omp writes it. */
export function addOmp(home: string, now: number, command = 'gh pr checkout 9'): void {
  const iso = (ms: number) => new Date(ms).toISOString()
  const t = now - 1_800_000
  const usage = (input: number, cacheWrite: number, cacheRead: number, output: number) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite })
  const lines = [
    { type: 'title', v: 1, title: '', updatedAt: iso(t) },
    { type: 'session', version: 3, id: 's-omp', timestamp: iso(t), cwd: 'C:\\Users\\x\\.orca\\bots\\demo-bot' },
    { type: 'model_change', id: 'a', timestamp: iso(t), model: 'anthropic/claude-opus-5-5' },
    { type: 'custom', customType: 'date-cwd-reminder', id: 'b', timestamp: iso(t + 100), data: { reminder: 'r'.repeat(40) } },
    { type: 'message', id: 'c', timestamp: iso(t + 100), message: { role: 'user', content: [{ type: 'text', text: 'Any open PRs? See pr#9.' }] } },
    { type: 'message', id: 'd', timestamp: iso(t + 1000), message: { role: 'assistant', model: 'claude-opus-5-5', responseId: 'r1', usage: usage(4, 1000, 2000, 60), content: [{ type: 'thinking', thinking: 'hm' }, { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command } }] } },
    // The same reply written again: must count once.
    { type: 'message', id: 'e', timestamp: iso(t + 1000), message: { role: 'assistant', model: 'claude-opus-5-5', responseId: 'r1', usage: usage(4, 1000, 2000, 60), content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command } }] } },
    { type: 'message', id: 'f', timestamp: iso(t + 1500), message: { role: 'toolResult', toolCallId: 'tc1', toolName: 'bash', content: [{ type: 'text', text: 'x'.repeat(200) }] } },
    // omp's own side call (a job caption): not counted.
    { type: 'model_usage', id: 'g', timestamp: iso(t + 1600), purpose: 'job-caption', model: 'claude-opus-5-5', usage: usage(576, 0, 0, 28) },
    { type: 'message', id: 'h', timestamp: iso(t + 2000), message: { role: 'assistant', model: 'claude-opus-5-5', responseId: 'r2', usage: usage(0, 0, 3100, 40), content: [{ type: 'text', text: 'Nothing to do. NO_REPLY' }] } }
  ]
  const dir = path.join(home, '.omp', 'agent', 'sessions', '-.orca-bots-demo-bot')
  fs.mkdirSync(path.join(dir, '2026-12-09T04-23-26-429Z_s-omp'), { recursive: true })
  fs.writeFileSync(path.join(dir, '2026-12-09T04-23-26-429Z_s-omp.jsonl'), lines.map((x) => JSON.stringify(x)).join('\n') + '\n')
  // The session's side folder holds a change log: not a transcript.
  fs.writeFileSync(path.join(dir, '2026-12-09T04-23-26-429Z_s-omp', 'changes.jsonl'), JSON.stringify({ type: 'change', at: t, tool: 'write' }) + '\n')
  // Another working folder's sessions: not a bot.
  fs.mkdirSync(path.join(home, '.omp', 'agent', 'sessions', '-tmp'), { recursive: true })
  fs.writeFileSync(path.join(home, '.omp', 'agent', 'sessions', '-tmp', 'x.jsonl'), lines.map((x) => JSON.stringify(x)).join('\n') + '\n')
}

/** Antigravity bot sessions in Orca agy-sessions, with a real conversation_summaries.db and a non-bot chat. */
export function addAntigravity(
  home: string,
  now: number,
  opts: { command?: string; withCheckpoint?: boolean; writeTool?: boolean } = {}
): void {
  const iso = (ms: number) => new Date(ms).toISOString()
  const t = now - 1_200_000
  const command = opts.command ?? 'gh pr checkout 11'
  const sessionDir = path.join(home, 'AppData', 'Roaming', 'orca', 'agy-sessions', 'hash1')
  fs.mkdirSync(sessionDir, { recursive: true })

  const db = new DatabaseSync(path.join(sessionDir, 'conversation_summaries.db'))
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        workspace_uris TEXT,
        parent_conversation_id TEXT,
        nesting_depth INTEGER
      )
    `)
    const ins = db.prepare('INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?)')
    ins.run('conv-bot', JSON.stringify(['file:///C:/Users/x/.orca/bots/rem']), '', 0)
    ins.run('conv-sub', JSON.stringify(['file:///C:/Users/x/.orca/bots/rem']), 'conv-bot', 1)
    ins.run('conv-nonbot', JSON.stringify(['file:///D:/Coding/app']), '', 0)
  } finally {
    db.close()
  }

  const writeTranscript = (cid: string, rows: unknown[], withFull = false) => {
    const dir = path.join(sessionDir, 'brain', cid, '.system_generated', 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'transcript.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n')
    if (withFull) {
      fs.writeFileSync(
        path.join(dir, 'transcript_full.jsonl'),
        JSON.stringify({ step_index: 99, type: 'PLANNER_RESPONSE', created_at: iso(t), model: 'gemini-4-neon-medium', input_tokens: 999999, cache_read_tokens: 0, output_tokens: 999999, content: 'full' }) + '\n'
      )
    }
  }

  const toolCalls: { name: string; args: Record<string, string> }[] = [
    { name: 'read_file', args: { Path: JSON.stringify('D:\\Coding\\repo\\README.md') } },
    { name: 'run_command', args: { CommandLine: JSON.stringify(command) } }
  ]
  if (opts.writeTool) toolCalls.push({ name: 'edit_file', args: { Path: JSON.stringify('D:\\Coding\\repo\\README.md') } })

  const botRows: unknown[] = [
    { step_index: 0, type: 'USER_INPUT', created_at: iso(t), content: 'Check pr#11 and verify status.' },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: iso(t + 1000), model: 'gemini-4-neon-medium', input_tokens: 4000, cache_read_tokens: 1000, output_tokens: 120, thinking: 'let me check', tool_calls: toolCalls },
    // Duplicate step_index: must be counted once.
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: iso(t + 1000), model: 'gemini-4-neon-medium', input_tokens: 4000, cache_read_tokens: 1000, output_tokens: 120, content: 'dup' },
    { step_index: 2, type: 'GENERIC', created_at: iso(t + 1200), content: 'r'.repeat(300) },
    { step_index: 3, type: 'GENERIC', created_at: iso(t + 1400), content: 'c'.repeat(500) },
    ...(opts.writeTool ? [{ step_index: 4, type: 'GENERIC', created_at: iso(t + 1500), content: 'edited' }] : []),
    { step_index: 5, type: 'SYSTEM_MESSAGE', created_at: iso(t + 1600), content: 's'.repeat(100) },
    { step_index: 6, type: 'ERROR_MESSAGE', created_at: iso(t + 1700), content: 'transient error' },
    { step_index: 7, type: 'PLANNER_RESPONSE', created_at: iso(t + 2000), model: 'gemini-4-neon-medium', input_tokens: 500, cache_read_tokens: 5000, output_tokens: 80, content: 'All clear. NO_REPLY' }
  ]
  if (opts.withCheckpoint) {
    botRows.push({ step_index: 8, type: 'CHECKPOINT', created_at: iso(t + 3000), input_tokens: 1200, cache_read_tokens: 800, output_tokens: 60, content: 'compacted summary' })
  }
  writeTranscript('conv-bot', botRows, true)

  writeTranscript('conv-sub', [
    { step_index: 0, type: 'USER_INPUT', created_at: iso(t + 500), content: 'Subagent task' },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: iso(t + 1000), model: 'gemini-4-neon-medium', input_tokens: 1000, cache_read_tokens: 0, output_tokens: 50, tool_calls: [{ name: 'call_mcp_tool', args: { ServerName: JSON.stringify('github'), ToolName: JSON.stringify('get_pr') } }] },
    { step_index: 2, type: 'GENERIC', created_at: iso(t + 1500), content: 'm'.repeat(200) },
    { step_index: 3, type: 'PLANNER_RESPONSE', created_at: iso(t + 2000), model: 'gemini-4-neon-medium', input_tokens: 100, cache_read_tokens: 1200, output_tokens: 30, content: 'done' }
  ])

  writeTranscript('conv-nonbot', [
    { step_index: 0, type: 'USER_INPUT', created_at: iso(t), content: 'Personal chat' },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: iso(t + 1000), model: 'gemini-4-neon-medium', input_tokens: 5000, cache_read_tokens: 0, output_tokens: 100, content: 'hi' }
  ])
}
