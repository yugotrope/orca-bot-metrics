// The collector and the summary on a made-up home folder: numbers small enough to check by hand.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import { baseName, commandWord } from './attrib'
import { botName, botOfCwd, extraRoots, olderCaches, parseWslList, readRuns, scan, writes, wsl, type Session } from './collect'
import { addAntigravity, addOmp, addPi, makeHome } from './fixture'
import { build } from './summary'

test('counts each reply once, splits Codex cached input, and joins a run to its PR', async () => {
  const now = Date.now()
  const { home, project } = makeHome(now)
  try {
    const { sessions } = await scan(30, home)
    assert.equal(sessions.length, 2)
    const claude = sessions.find((s) => s.prov === 'claude')!
    assert.equal(claude.bot, 'gilfoyle')
    assert.equal(claude.kind, 'station:reviewer')
    assert.equal(claude.project, 'demo')
    assert.equal(claude.ws, 'bot-reviewer-20261130T101045')
    assert.equal(claude.pr, 7)
    assert.equal(claude.noreply, false)
    // m1 once (10 + 1000 + 5000 + 90) plus m2 (6200 + 100); the side-task line is not counted
    assert.deepEqual(claude.rows.map((r) => [r.inp, r.cw, r.cr, r.out, r.calls]), [[10, 1000, 11200, 190, 2]])
    const codex = sessions.find((s) => s.prov === 'codex')!
    assert.equal(codex.bot, 'big-head')
    assert.equal(codex.kind, 'station:qa')
    assert.equal(codex.noreply, true)
    assert.deepEqual(codex.rows.map((r) => [r.model, r.inp, r.cr, r.out]), [['gpt-6.2-sol', 1500, 5000, 70]])

    const s = build({ sessions, runs: { demo: readRuns(project) }, days: 7, now, markers: [{ day: '2026-11-30', label: 'x' }], scan: null, scanning: false })
    assert.equal(s.totals.total, 12400 + 6570)
    assert.equal(s.totals.sessions, 2)
    assert.equal(s.totals.noreplySessions, 1)
    assert.equal(s.totals.noreplyTokens, 6570)
    assert.deepEqual(s.byBot.map((g) => [g.key, g.total]), [['Gilfoyle', 12400], ['Big Head', 6570]])
    assert.deepEqual(s.byKind.map((g) => g.key), ['Review', 'QA'])
    const f = s.flows[0]
    assert.deepEqual([f.opened, f.merged, f.prsReviewed, f.prsSentBack, f.reviewPass], [1, 1, 1, 1, 1])
    assert.equal(f.tokensPerMerged, 12400)
    assert.equal(s.prs.length, 1)
    assert.equal(s.where.total, 12400 + 6570)
    assert.equal(s.where.cats[0].cat, 'Startup context')
    assert.equal(s.where.cats[0].total, 6010 * 2 + 3000 * 2)
    assert.equal(s.where.startupAvg, Math.round((6010 + 3000) / 2))
    assert.equal(s.prs[0].cats['Startup context'], 12020)
    assert.deepEqual(build({ sessions, runs: {}, days: 7, now, markers: [], scan: null, scanning: false, filter: { bot: 'Big Head' } }).where.total, 6570)
    assert.deepEqual([s.prs[0].pr, s.prs[0].total, s.prs[0].exact, s.prs[0].state, s.prs[0].sentBack], [7, 12400, true, 'merged', 1])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

// Worktree names: old bot-<station>-<ts>, new bot-<station>-<ts>-<pid>-<random> (Orca Bot Factory).
for (const ws of ['bot-reviewer-20261130T101045', 'bot-reviewer-20261202T124237-48211-17250']) {
  test(`joins a run to its PR by the whole worktree name ${ws}`, async () => {
    const now = Date.now()
    const { home, project } = makeHome(now, ws)
    try {
      const { sessions } = await scan(30, home)
      const claude = sessions.find((s) => s.prov === 'claude')!
      assert.equal(claude.ws, ws)
      const s = build({ sessions, runs: { demo: readRuns(project) }, days: 7, now, markers: [], scan: null, scanning: false })
      assert.deepEqual([s.prs.length, s.prs[0].pr, s.prs[0].exact], [1, 7, true])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
}

// A run can also sit in an Orca workspace folder instead of <project>-wt: the name is the same, the folder before it is not.
for (const dir of ['/Users/x/orca/workspaces/demo', 'C:\\Users\\x\\orca\\workspaces\\demo']) {
  test(`joins a run to its PR from an Orca workspace folder ${dir}`, async () => {
    const now = Date.now()
    const { home, project } = makeHome(now)
    try {
      const claudeFile = path.join(home, '.claude', 'projects', '-Users-x--orca-bots-gilfoyle', 's-claude.jsonl')
      const claude = fs.readFileSync(claudeFile, 'utf8').split('\n')
      const call = JSON.parse(claude[1])
      const sep = dir.includes('\\') ? '\\' : '/'
      call.message.content[0].input.command = `cd ${dir}${sep}bot-reviewer-20261130T101045 && factory/bin/verdict.sh 7 review pass r.md`
      claude[1] = JSON.stringify(call)
      fs.writeFileSync(claudeFile, claude.join('\n'))

      const { sessions } = await scan(30, home)
      const c = sessions.find((s) => s.prov === 'claude')!
      assert.equal(c.ws, 'bot-reviewer-20261130T101045')
      const s = build({ sessions, runs: { demo: readRuns(project) }, days: 7, now, markers: [], scan: null, scanning: false })
      assert.deepEqual([s.prs.length, s.prs[0].pr, s.prs[0].exact], [1, 7, true])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
}

test('reads Windows paths: a Codex bot folder, a station prompt with a drive path and a worktree with backslashes', async () => {
  const now = Date.now()
  const { home, project } = makeHome(now)
  try {
    // Rewrite the made-up transcripts the way they look on Windows.
    const codexFile = path.join(home, '.codex', 'sessions', '2026', '11', '30', 'rollout-s-codex.jsonl')
    const codex = fs.readFileSync(codexFile, 'utf8').split('\n')
    const meta = JSON.parse(codex[0])
    meta.payload.cwd = 'C:\\Users\\x\\.orca\\bots\\big-head'
    codex[0] = JSON.stringify(meta)
    fs.writeFileSync(codexFile, codex.join('\n'))
    const claudeFile = path.join(home, '.claude', 'projects', '-Users-x--orca-bots-gilfoyle', 's-claude.jsonl')
    const claude = fs.readFileSync(claudeFile, 'utf8').split('\n')
    const first = JSON.parse(claude[0])
    first.message.content = 'Project: demo (C:\\src\\demo, GitHub o/demo). Station: reviewer. Follow C:\\src\\demo/factory/RUN.md.'
    claude[0] = JSON.stringify(first)
    const call = JSON.parse(claude[1])
    call.message.content[0].input.command = 'cd C:\\src\\demo-wt\\bot-reviewer-20261130T101045 && factory\\bin\\verdict.sh 7 review pass r.md'
    claude[1] = JSON.stringify(call)
    fs.writeFileSync(claudeFile, claude.join('\n'))

    const { sessions } = await scan(30, home)
    assert.deepEqual(sessions.map((s) => [s.prov, s.bot]).sort(), [['claude', 'gilfoyle'], ['codex', 'big-head']])
    const c = sessions.find((s) => s.prov === 'claude')!
    assert.deepEqual([c.kind, c.project, c.projectPath], ['station:reviewer', 'demo', 'C:\\src\\demo'])
    // The worktree name still joins the run to its PR through the run log.
    assert.equal(c.ws, 'bot-reviewer-20261130T101045')
    const s = build({ sessions, runs: { demo: readRuns(project) }, days: 7, now, markers: [], scan: null, scanning: false })
    assert.deepEqual([s.prs.length, s.prs[0].pr, s.prs[0].exact], [1, 7, true])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

const flat = (s: Session) => {
  const out: Record<string, [number, number]> = {}
  for (const d of Object.values(s.bd)) for (const [k, v] of Object.entries(d)) {
    const e = (out[k] ??= [0, 0])
    e[0] += v[0]
    e[1] += v[1]
  }
  return out
}

test('splits each call over what its context holds, and the parts add up to the total', async () => {
  const { home } = makeHome(Date.now())
  try {
    const { sessions } = await scan(30, home)
    const claude = sessions.find((s) => s.prov === 'claude')!
    const b = flat(claude)
    const sum = Object.values(b).reduce((a, v) => a + v[1], 0)
    assert.ok(Math.abs(sum - 12400) <= Object.keys(b).length, `sum ${sum}`)
    // The first context (6010) is paid by both calls.
    assert.deepEqual(b['Startup context|context'], [6010, 12020])
    // m1's 90 output tokens come back as "own earlier output" in m2; the other 100 are the tool output and the list.
    const own = Object.entries(b).filter(([k]) => k.startsWith('Own earlier output|')).reduce((a, [, v]) => a + v[1], 0)
    assert.equal(own, 90)
    const shell = b['Shell output|verdict.sh']
    const list = b['Harness lists|Tool list']
    assert.ok(shell && list, Object.keys(b).join(','))
    assert.equal(shell[0] + list[0], 100)
    assert.ok(shell[0] > list[0])
    assert.equal(claude.startup, 6010)
    assert.deepEqual(claude.steps.map((x) => [x.ctx, x.out, x.seg ?? 0]), [[6010, 90, 1], [6200, 100, 0]])

    const codex = sessions.find((s) => s.prov === 'codex')!
    const c = flat(codex)
    assert.deepEqual(c['Startup context|context'], [3000, 6000])
    assert.deepEqual(c['Own earlier output|Tool calls'], [50, 50])
    assert.deepEqual(c['Shell output|gh pr'], [450, 450])
    assert.equal(Object.values(c).reduce((a, v) => a + v[1], 0), 6570)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('names a shell command by its program, after any cd', () => {
  assert.equal(commandWord('cd /x && sed -n 1,2p f'), 'sed')
  assert.equal(commandWord('cd "/a b"\ngh pr diff 7'), 'gh pr')
  assert.equal(commandWord('git -C /x log --oneline'), 'git log')
  assert.equal(commandWord('FOO=1 npm run build'), 'npm run')
  assert.equal(commandWord('/usr/bin/grep -n x f'), 'grep')
  assert.equal(commandWord('$(git rev-parse --show-toplevel)/x.sh'), 'script')
  assert.equal(commandWord('cd /x'), 'cd')
})

// "No work" means ended with NO_REPLY and changed nothing: a run that reports and then says NO_REPLY did work.
test('writes(): edits, commits, pushes, issue and PR writes, messages and stage changes count; reads do not', () => {
  for (const [name, cmd] of [['Edit', ''], ['apply_patch', ''], ['Bash', 'cd /x && git push origin HEAD:refs/heads/f'], ['Bash', 'gh pr comment 7 --body-file r.md'],
    ['Bash', 'gh api repos/o/r/issues/7/labels -X POST -f labels[]=x'], ['Bash', '$STATE/bin/stage.sh pr 7 check'], ['Bash', 'orca orchestration send --to bot:Monica'],
    ['exec', "text((await tools.exec_command({cmd:'git commit -qm x'})).output)"]] as const) assert.equal(writes(name, cmd), true, `${name} ${cmd}`)
  for (const cmd of ['gh pr view 7 --json body', 'git fetch -q origin', 'git log --oneline -5', 'gh api repos/o/r/pulls/7', 'grep -n stage.sh_x README', 'factory/bin/lease.sh done k:1'])
    assert.equal(writes('Bash', cmd), false, cmd)
})

function editClaude(home: string, edit: (lines: any[]) => void): void {
  const f = path.join(home, '.claude', 'projects', '-Users-x--orca-bots-gilfoyle', 's-claude.jsonl')
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  edit(lines)
  fs.writeFileSync(f, lines.map((x) => JSON.stringify(x)).join('\n') + '\n')
}

test('a run that ends with NO_REPLY after writing is not counted as empty; one that only read is', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  try {
    // The review run ends with NO_REPLY after its verdict.sh (a write): it did work.
    editClaude(home, (l) => { l[l.length - 1].message.content[1].text = 'Posted the review. NO_REPLY' })
    let c = (await scan(30, home)).sessions.find((s) => s.prov === 'claude')!
    assert.equal(c.noreply, false)
    // Only reads before NO_REPLY: empty.
    editClaude(home, (l) => {
      l[1].message.content[0].input.command = 'gh pr view 7'
      l[l.length - 1].message.content[0].input.command = 'git fetch -q origin'
    })
    c = (await scan(30, home)).sessions.find((s) => s.prov === 'claude')!
    assert.equal(c.noreply, true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("Orca's Look around runs are their own kind, with their own Optimize item instead of a precheck", async () => {
  const now = Date.now()
  const { home, project } = makeHome(now)
  try {
    editClaude(home, (l) => {
      l[0].message.content = 'Look around: find what is waiting on your owner and suggest up to 5 next steps.'
      l[1].message.content[0].input.command = 'gh issue list'
      l[l.length - 1].message.content = [{ type: 'text', text: 'Nothing new. NO_REPLY' }]
    })
    const { sessions } = await scan(30, home)
    const c = sessions.find((s) => s.prov === 'claude')!
    assert.deepEqual([c.kind, c.noreply], ['lookaround', true])
    const s = build({ sessions, runs: { demo: readRuns(project) }, days: 7, now, markers: [], scan: null, scanning: false })
    assert.ok(s.byKind.some((g) => g.key === 'Look around'))
    const look = s.where.insights.find((i: any) => i.id === 'lookaround')
    assert.ok(look && look.now === 12400 && look.effort === 'quick')
    // The precheck item only covers the Codex QA station run now.
    const pre = s.where.insights.find((i: any) => i.id === 'noreply')
    assert.ok(pre && pre.now === 6570)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('counts the bots of another home (a WSL distro) under their own host, never mixed with this one', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  const { home: wsl } = makeHome(now)
  try {
    // The same bot folder on the other host, plus the scratchpad folder of one of its sessions.
    const src = path.join(wsl, '.claude', 'projects', '-Users-x--orca-bots-gilfoyle', 's-claude.jsonl')
    const linux = path.join(wsl, '.claude', 'projects', '-home-x--orca-bots-gilfoyle')
    const pad = path.join(wsl, '.claude', 'projects', '-tmp-claude-1000--home-x--orca-bots-gilfoyle-a73e4122-7087-4fc9-a9be-9184edcf3bd0-scratchpad')
    fs.mkdirSync(linux)
    fs.mkdirSync(pad)
    fs.renameSync(src, path.join(linux, 's-claude.jsonl'))
    fs.copyFileSync(path.join(linux, 's-claude.jsonl'), path.join(pad, 's-pad.jsonl'))
    const { sessions } = await scan(30, home, undefined, [{ home: wsl, host: 'Ubuntu' }])
    assert.deepEqual(sessions.map((s) => [s.prov, s.bot]).sort(), [
      ['claude', 'gilfoyle'], ['claude', 'gilfoyle@Ubuntu'], ['claude', 'gilfoyle@Ubuntu'], ['codex', 'big-head'], ['codex', 'big-head@Ubuntu']
    ])
    const s = build({ sessions, runs: {}, days: 7, now, markers: [], scan: null, scanning: false })
    assert.deepEqual(s.byBot.map((g) => [g.key, g.total]).sort(), [['Big Head (Ubuntu)', 6570], ['Big Head', 6570], ['Gilfoyle (Ubuntu)', 24800], ['Gilfoyle', 12400]])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(wsl, { recursive: true, force: true })
  }
})

test('reads running WSL distros from wsl.exe output and extra homes from the environment', async () => {
  const utf16 = Buffer.from('\uFEFFUbuntu\r\nDebian\r\n', 'utf16le')
  assert.deepEqual(parseWslList(utf16), ['Ubuntu', 'Debian'])
  assert.deepEqual(parseWslList(Buffer.from('There are no running distributions.\r\n', 'utf16le')), [])
  assert.equal(botName('demo-bot@Ubuntu'), 'Demo-bot (Ubuntu)')
  const env = { extra: process.env.BOT_METRICS_EXTRA_HOMES, wsl: process.env.BOT_METRICS_WSL }
  const running = wsl.running
  wsl.running = async () => []
  process.env.BOT_METRICS_EXTRA_HOMES = ['srv=/mnt/srv/home', '/other/home', ''].join(path.delimiter)
  try {
    assert.deepEqual(await extraRoots(), [{ host: 'srv', home: '/mnt/srv/home' }, { host: 'home', home: '/other/home' }])
  } finally {
    wsl.running = running
    for (const [k, v] of [['BOT_METRICS_EXTRA_HOMES', env.extra], ['BOT_METRICS_WSL', env.wsl]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

// A distro's root folder seen from Windows (\\wsl.localhost\<distro>) stands in as a plain folder here, so this runs anywhere.
test('finds the homes of running distros only, and none with BOT_METRICS_WSL=0', async () => {
  const now = Date.now()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-distro-'))
  const { home: user } = makeHome(now)
  const { home: admin } = makeHome(now)
  const saved = { ...wsl }
  const env = { extra: process.env.BOT_METRICS_EXTRA_HOMES, wsl: process.env.BOT_METRICS_WSL }
  try {
    fs.mkdirSync(path.join(root, 'home'))
    fs.renameSync(user, path.join(root, 'home', 'demo'))
    fs.renameSync(admin, path.join(root, 'root'))
    fs.mkdirSync(path.join(root, 'home', 'empty')) // a user without transcripts is skipped
    delete process.env.BOT_METRICS_EXTRA_HOMES
    delete process.env.BOT_METRICS_WSL
    const asked: string[] = []
    wsl.running = async () => ['Ubuntu']
    wsl.root = (d) => (asked.push(d), root)
    const roots = await extraRoots()
    assert.deepEqual(asked, ['Ubuntu'])
    assert.deepEqual(roots, [{ home: path.join(root, 'home', 'demo'), host: 'Ubuntu' }, { home: path.join(root, 'root'), host: 'Ubuntu' }])
    const { home } = makeHome(now)
    try {
      const { sessions } = await scan(30, home, undefined, roots)
      assert.deepEqual(sessions.filter((s) => s.bot.endsWith('@Ubuntu')).map((s) => s.bot).sort(), ['big-head@Ubuntu', 'big-head@Ubuntu', 'gilfoyle@Ubuntu', 'gilfoyle@Ubuntu'])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
    process.env.BOT_METRICS_WSL = '0'
    assert.deepEqual(await extraRoots(), [])
  } finally {
    Object.assign(wsl, saved)
    for (const [k, v] of [['BOT_METRICS_EXTRA_HOMES', env.extra], ['BOT_METRICS_WSL', env.wsl]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a scan reports the sessions read so far while it runs', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  try {
    let t = 0
    const real = Date.now
    // A clock that moves a second on every look, so each file is a progress point.
    Date.now = () => real() + 1000 * t++
    const seen: number[][] = []
    try {
      await scan(30, home, undefined, [], (p) => seen.push([p.done, p.total, p.sessions.length]))
    } finally {
      Date.now = real
    }
    assert.ok(seen.length > 0)
    assert.ok(seen.every(([done, total, n]) => done < total && n <= done))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a new cache file replaces the older versions, never a newer one', () => {
  assert.deepEqual(olderCaches(['cache.json', 'cache-v6.json', 'cache-v7.json', 'cache-v8.json', 'cache-v6.json.tmp', 'thumbs', 'other.json'], 7),
    ['cache.json', 'cache-v6.json', 'cache-v6.json.tmp'])
})

test('reads an omp session: each reply once, cache read and write, no side calls, NO_REPLY, Windows working folder', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addOmp(home, now)
  try {
    const { sessions } = await scan(30, home)
    // One omp session: not the side folder's change log, not the other working folder.
    assert.equal(sessions.filter((s) => s.prov === 'omp').length, 1)
    const omp = sessions.find((s) => s.prov === 'omp')!
    assert.equal(omp.id, 's-omp')
    assert.equal(omp.bot, 'demo-bot')
    assert.equal(omp.kind, 'chat')
    assert.equal(omp.noreply, true)
    assert.equal(omp.pr, 9)
    assert.equal(omp.t1 - omp.t0, 2000)
    assert.deepEqual(omp.rows.map((r) => [r.model, r.inp, r.cw, r.cr, r.out, r.calls]), [['claude-opus-5-5', 4, 1000, 5100, 100, 2]])
    assert.equal(omp.startup, 3004)
    const b = flat(omp)
    assert.equal(Object.values(b).reduce((a, v) => a + v[1], 0), 6204)
    assert.ok(b['Shell output|gh pr'], Object.keys(b).join(','))
    const s = build({ sessions, runs: {}, days: 7, now, markers: [], scan: null, scanning: false })
    assert.deepEqual(s.byBot.find((g) => g.key === 'Demo-bot')?.total, 6204)
    assert.equal(botOfCwd('C:\\Users\\x\\.orca\\bots\\demo-bot'), 'demo-bot')
    assert.equal(botOfCwd('/home/x/.orca/bots/other-bot/'), 'other-bot')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('an omp run that writes before NO_REPLY is not counted as empty', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addOmp(home, now, 'gh pr comment 9 --body-file r.md')
  try {
    const omp = (await scan(30, home)).sessions.find((s) => s.prov === 'omp')!
    assert.equal(omp.noreply, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('reads Antigravity bot sessions: filters non-bots, ignores transcript_full, sums tokens, attributes tools and checkpoints', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addAntigravity(home, now, { withCheckpoint: true })
  try {
    const { sessions } = await scan(30, home)
    const agy = sessions.filter((s) => s.prov === 'antigravity')
    // Only the two bot sessions (conv-bot and conv-sub); conv-nonbot and transcript_full.jsonl are excluded.
    assert.equal(agy.length, 2)
    assert.ok(!agy.some((s) => s.id === 'conv-nonbot'))

    const main = agy.find((s) => s.id === 'conv-bot')!
    assert.equal(main.bot, 'rem')
    assert.equal(main.sub, false)
    assert.equal(main.noreply, true)
    assert.equal(main.pr, 11)
    assert.equal(main.compactions, 1)
    assert.equal(main.startup, 5000)
    // Call 1: 4000+1000+120, Call 2: 500+5000+80, Checkpoint: 1200+800+60 -> inp 5700, cw 0, cr 6800, out 260, calls 3 (total 12760).
    assert.deepEqual(main.rows.map((r) => [r.model, r.inp, r.cw, r.cr, r.out, r.calls]), [['gemini-4-neon-medium', 5700, 0, 6800, 260, 3]])
    const b = flat(main)
    const sum = Object.values(b).reduce((a, v) => a + v[1], 0)
    assert.ok(Math.abs(sum - 12760) <= Object.keys(b).length, `sum ${sum}`)
    assert.ok(b['File reads|README.md'], Object.keys(b).join(','))
    assert.ok(b['Shell output|gh pr'], Object.keys(b).join(','))
    assert.ok(b['Harness lists|System messages'], Object.keys(b).join(','))
    assert.ok(b['Compacted summary|summary'], Object.keys(b).join(','))
    assert.equal(baseName('D:\\Coding\\repo\\README.md'), 'README.md')
    assert.equal(baseName('/home/x/repo/README.md'), 'README.md')

    const sub = agy.find((s) => s.id === 'conv-sub')!
    assert.equal(sub.bot, 'rem')
    assert.equal(sub.sub, true)
    assert.equal(sub.noreply, false)
    const sb = flat(sub)
    assert.ok(sb['MCP tools|github'], Object.keys(sb).join(','))

    const summary = build({ sessions, runs: {}, days: 7, now, markers: [], scan: null, scanning: false })
    assert.equal(summary.byBot.find((g) => g.key === 'Rem')?.total, 12760 + 2380)
    const topRem = summary.top.find((r) => r.id === 'conv-bot')!
    assert.equal(topRem.prov, 'antigravity')
    const topClaude = summary.top.find((r) => r.id === 's-claude')!
    assert.equal(topClaude.prov, 'claude')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('an Antigravity run that writes before NO_REPLY is not counted as empty', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addAntigravity(home, now, { writeTool: true })
  try {
    const main = (await scan(30, home)).sessions.find((s) => s.id === 'conv-bot')!
    assert.equal(main.noreply, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('an Antigravity run that writes via run_command before NO_REPLY is not counted as empty', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addAntigravity(home, now, { command: 'orca orchestration send --to bot:Rem' })
  try {
    const main = (await scan(30, home)).sessions.find((s) => s.id === 'conv-bot')!
    assert.equal(main.noreply, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('an Antigravity run that calls orca orchestration reply before NO_REPLY is not counted as empty', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addAntigravity(home, now, { command: 'orca orchestration reply --id msg_1 --body "done"' })
  try {
    const main = (await scan(30, home)).sessions.find((s) => s.id === 'conv-bot')!
    assert.equal(main.noreply, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('reads all local Pi sessions: bot vs non-bot attribution, provider/model switching, tools, system ignore, and responseId dedup', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  addPi(home, now)
  try {
    const { sessions } = await scan(30, home)
    const pi = sessions.filter((s) => s.prov === 'pi')
    assert.equal(pi.length, 3)

    const botRun = pi.find((s) => s.id === 's-pi-bot')!
    assert.equal(botRun.bot, 'rem')
    assert.equal(botRun.project, '')
    assert.equal(botRun.noreply, true)
    assert.equal(botRun.pr, 15)
    assert.equal(botRun.startup, 3000)
    // Call 1 (deepseek/deepseek-flash): 1000+200+1800+80 = 3080 (deduped)
    // Call 2 (anthropic/claude-sonnet-4-5): 200+0+3400+50 = 3650
    const byModel = botRun.rows.map((r) => [r.model, r.inp, r.cw, r.cr, r.out, r.calls]).sort()
    assert.deepEqual(byModel, [
      ['anthropic/claude-sonnet-4-5', 200, 0, 3400, 50, 1],
      ['deepseek/deepseek-flash', 1000, 200, 1800, 80, 1]
    ])
    const b = flat(botRun)
    const sum = Object.values(b).reduce((a, v) => a + v[1], 0)
    assert.ok(Math.abs(sum - 6730) <= Object.keys(b).length, `sum ${sum}`)
    assert.ok(b['File reads|app.ts'], Object.keys(b).join(','))
    assert.ok(b['Shell output|gh pr'], Object.keys(b).join(','))
    assert.ok(b['Other tools|codemode'], Object.keys(b).join(','))
    // role: 'system' must be ignored (no Harness lists|Notices).
    assert.equal(b['Harness lists|Notices'], undefined)

    const threadRun = pi.find((s) => s.id === 's-pi-thread')!
    assert.equal(threadRun.bot, 'pi')
    assert.equal(threadRun.project, '')
    assert.deepEqual(threadRun.rows.map((r) => [r.model, r.inp, r.cr, r.out]), [['deepseek/deepseek-v4-pro', 500, 1500, 40]])

    const wsRun = pi.find((s) => s.id === 's-pi-ws')!
    assert.equal(wsRun.bot, 'pi')
    assert.equal(wsRun.project, 'CodeReviewer')
    assert.equal(wsRun.projectPath, '')
    assert.deepEqual(wsRun.rows.map((r) => [r.model, r.inp, r.cw, r.cr, r.out]), [['anthropic/claude-sonnet-4-5', 800, 100, 1100, 60]])

    const summary = build({ sessions, runs: {}, days: 7, now, markers: [], scan: null, scanning: false })
    assert.equal(summary.byBot.find((g) => g.key === 'Pi')?.total, 2040 + 2060)
    assert.equal(summary.byBot.find((g) => g.key === 'Rem')?.total, 6730)
    assert.equal(summary.byModel.find((g) => g.key === 'deepseek/deepseek-flash')?.total, 3080)
    assert.equal(summary.byModel.find((g) => g.key === 'deepseek/deepseek-v4-pro')?.total, 2040)
    assert.equal(summary.byModel.find((g) => g.key === 'anthropic/claude-sonnet-4-5')?.total, 3650 + 2060)
    const topPi = summary.top.find((r) => r.id === 's-pi-bot')!
    assert.equal(topPi.prov, 'pi')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('a Pi run that writes via edit, write, or bash commit before NO_REPLY is not counted as empty', async () => {
  const now = Date.now()
  for (const opts of [{ writeTool: 'edit' as const }, { writeTool: 'write' as const }, { command: 'git commit -m "fix"' }]) {
    const { home } = makeHome(now)
    addPi(home, now, { ...opts, onlyBot: true })
    try {
      const pi = (await scan(30, home)).sessions.find((s) => s.id === 's-pi-bot')!
      assert.equal(pi.noreply, false)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }
})

test('Pi ignores zero-token error turns, uses line-counter fallback, and does not misattribute non-bot orca-bots-* workspaces', async () => {
  const now = Date.now()
  const { home } = makeHome(now)
  const iso = (ms: number) => new Date(ms).toISOString()
  const t = now - 600_000
  const dir = path.join(home, '.pi', 'agent', 'sessions', '--D--Coding-orca-bots-demo--')
  fs.mkdirSync(dir, { recursive: true })
  const rows = [
    { type: 'session', version: 3, id: 's-pi-edge', timestamp: iso(t), cwd: 'D:\\Coding\\orca-bots-demo' },
    { type: 'model_change', id: 'mc1', timestamp: iso(t), provider: 'deepseek', modelId: 'deepseek-flash' },
    { type: 'message', id: 'u1', timestamp: iso(t + 100), message: { role: 'user', content: [{ type: 'text', text: 'Run check' }] } },
    // Initial zero-token error turn: must not set startup=0 or count as a call.
    { type: 'message', id: 'err0', timestamp: iso(t + 200), message: { role: 'assistant', provider: 'deepseek', model: 'deepseek-flash', stopReason: 'error', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, content: [] } },
    // First real call (missing both responseId and d.id -> line-counter fallback).
    { type: 'message', timestamp: iso(t + 500), message: { role: 'assistant', provider: 'deepseek', model: 'deepseek-flash', usage: { input: 1000, output: 50, cacheRead: 2000, cacheWrite: 0 }, content: [{ type: 'text', text: 'step 1' }] } },
    // Mid-session zero-token error turn: must not trigger a false compaction or inflate calls.
    { type: 'message', id: 'err1', timestamp: iso(t + 800), message: { role: 'assistant', provider: 'deepseek', model: 'deepseek-flash', stopReason: 'aborted', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, content: [] } },
    // Second real call (also missing responseId and d.id -> must NOT collide with first real call).
    { type: 'message', timestamp: iso(t + 1200), message: { role: 'assistant', provider: 'deepseek', model: 'deepseek-flash', usage: { input: 200, output: 40, cacheRead: 3000, cacheWrite: 0 }, content: [{ type: 'text', text: 'step 2' }] } }
  ]
  fs.writeFileSync(path.join(dir, '2026-12-30T06-30-00-000Z_s-pi-edge.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n')
  try {
    const { sessions } = await scan(30, home)
    const s = sessions.find((x) => x.id === 's-pi-edge')!
    assert.ok(s)
    assert.equal(s.bot, 'pi')
    assert.equal(s.project, 'orca-bots-demo')
    assert.equal(s.startup, 3000)
    assert.equal(s.compactions, 0)
    assert.deepEqual(s.rows.map((r) => [r.model, r.inp, r.cr, r.out, r.calls]), [['deepseek/deepseek-flash', 1200, 5000, 90, 2]])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
