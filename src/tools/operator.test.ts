import { fakeDone } from '../harness/completion-fixture.js';
// The front's three powers (tasks 2026-09-17 row 1): what the board says, what an act runs, what git may do.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// The table is read as it is; one case closes a row the chat may run, to see the act refuse it.
vi.mock('../core/commands.js', { spy: true });
import { act } from './act.js';
import { board, boardText } from './board.js';
import { reportSaid } from './unreported.js';
import { toolCtx } from './fixture.js';
import type { ToolContext } from './types.js';
import { git, gitPermission, gitWith, NO_REPO } from './git.js';
import { tools } from './index.js';
import { createRegistry } from './registry.js';
import { askingPermits, createDispatcher } from '../harness/dispatch.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { notFromAPhone } from '../core/relay.js';
import { chatHelp, commandNamed, COMMANDS } from '../core/commands.js';
import { KEPT_NO, NO_KEPT_SAID } from '../core/declared-keep.js';
import { putProjectBack } from '../harness/snapshot.js';
import { recording } from '../harness/fixture.js';
import { err, ok } from '../core/result.js';
import { seedStore } from '../memory/fixture.js';
import { openDb } from '../memory/db.js';
import { paths } from '../core/paths.js';


/** A bare repo in a folder of its own, made the repo's origin: a push lands there. */
// Outside the temp folders: a push to a folder a shell line can write is refused (`git-programs.ts writableRemote`).
const bareOrigin = (repo: string): Promise<string> => {
  mkdirSync(paths.home, { recursive: true });
  const origin = mkdtempSync(join(paths.home, 'origin-'));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', origin]);
  return Promise.resolve(origin);
};
describe('the board tool (know)', () => {
  it('lists every live row and the newest finished ones, with cost, branch, state and summary', async () => {
    const c = toolCtx();
    const a = c.store.addTask('add a readme\nDone when: it exists', 'implement');
    const b = c.store.addTask('why does the build fail', 'investigate');
    if (!a.ok || !b.ok) throw new Error('no rows');
    expect(fakeDone(c.store, a.value, { summary: 'README added', branch: 'briefy/task-1', costUsd: 0.42 }).ok).toBe(true);
    c.store.updateTask(b.value, { state: 'running', adapter: 'raw-openai', lastAction: 'Read src/x.ts' });
    const text = boardText(c.store, { all: false });
    expect(text).toContain('#1 · done · implement · no worker yet · $0.42 · branch briefy/task-1 · add a readme [12 of 33 characters of the brief shown; board with id "1" has it whole] · summary: README added');
    // Who pays, and no `$0.00` for a turn not billed yet: on that, the chat would tell the user that a key worker runs
    // on their plan.
    expect(text).toContain('#2 · running · investigate · raw-openai · paid by your API key · no cost billed yet — a turn is billed when it ends · no branch · why does the build fail · last: Read src/x.ts');
    // The model, the limits and the spend, in `/status details`' own words: no typed line carries them.
    const commands: string[] = [];
    const said = await board.invoke({}, { ...c, command: (line) => { commands.push(line); return Promise.resolve(ok('ceilings · $20 a goal')); } });
    expect(said.ok && typeof said.value === 'string' ? said.value.startsWith(`${text}\n\nceilings · $20 a goal\n\nevery command the user can type: `) : said).toBe(true);
    expect(said.ok ? String(said.value).split('\n').at(-1)?.split(' ') : []).toEqual(expect.arrayContaining(['/merge', '/review', '/undo']));
    expect(commands).toEqual(['/status details']);
  });

  it('says how much of a brief and a summary it shows, and gives the task or goal of an id whole', async () => {
    const c = toolCtx(), brief = `move the parser\n${'every caller too. '.repeat(20)}end of brief`, summary = `${'moved it all '.repeat(20)}end of summary`;
    const a = c.store.addTask(brief, 'implement'), g = c.store.addGoal('ship the login page\nwith its tests', '/r');
    if (!a.ok || !g.ok) throw new Error('no rows');
    expect(fakeDone(c.store, a.value, { summary, branch: 'briefy/task-1', costUsd: 0 }).ok).toBe(true);
    const listed = boardText(c.store, { all: true });
    expect(listed).toContain(`move the parser [15 of ${String(brief.length)} characters of the brief shown; board with id "${a.value}" has it whole]`);
    expect(listed).toContain(`of ${String(summary.length)} characters of the summary shown; board with id "${a.value}" has it whole]`);
    const whole = async (id: string): Promise<unknown> => { const said = await board.invoke({ id }, c); return said.ok ? said.value : said.error; };
    expect(await whole(`#${a.value}`)).toContain(`${brief} · summary: ${summary}`);
    expect(await whole(g.value)).toContain('ship the login page\nwith its tests');
    expect(await whole('99')).toBe('no task or goal 99 on this board');
  });

  it('says a stop asked of a running task, until its worker has stopped', () => {
    const c = toolCtx(), task = c.store.addTask('a task', 'implement');
    if (!task.ok) throw task.error;
    const said = (): string => boardText(c.store, { all: true }).split(' · ')[1] ?? '';
    expect(c.store.updateTask(task.value, { state: 'running', stopReason: 'stopped with /kill' }).ok).toBe(true);
    const asked = said();
    expect(c.store.updateTask(task.value, { state: 'failed', summary: 'killed by you: stopped with /kill' }).ok).toBe(true);
    expect([asked, said()]).toEqual(['running, asked to stop', 'stopped']);
  });

  // Step 4 (#160 #162 #164): a room you closed read `failed` to the chat; a task you stopped reads `stopped`.
  it('says closed for a room you closed and stopped for a task you stopped, never failed', () => {
    const c = toolCtx();
    const [room, task] = [c.store.addTask('a room', 'implement'), c.store.addTask('a task', 'implement')];
    if (!room.ok || !task.ok) throw new Error('no rows');
    c.store.updateTask(room.value, { state: 'failed', summary: 'killed by you: removed from the crew', room: 'session-1' });
    c.store.updateTask(task.value, { state: 'failed', summary: 'killed by you: stopped from the board' });
    const text = boardText(c.store, { all: true });
    expect(text).toContain(`#${room.value} · closed ·`);
    expect(text).toContain(`#${task.value} · stopped ·`);
  });

  // Asked for the report of a task that was stopped before it wrote one, Briefy said only that there was none.
  it('reports a stopped task by its state, what it left and where, and its worker’s last words', async () => {
    const c = toolCtx(), id = c.store.addTask('write the checker', 'implement'), at = await tempRepo();
    if (!id.ok) throw new Error('no row');
    await writeFile(join(at, 'parse.ts'), 'x\n');
    c.store.updateTask(id.value, { state: 'failed', summary: 'killed by you while running', branch: 'feat/checker', worktree: at });
    const says = (text: string, seq: number): void => { c.store.appendEvent({ type: 'worker.text', taskId: id.value, workerId: 'w1', text, seq, at: seq, repo: '' }); };
    says('Reading the parser.', 1);
    const lines = Array.from({ length: 14 }, (_, i) => `line ${String(i + 1)}`);
    says(lines.join('\n'), 2);
    const said = await reportSaid(c.store, `#${id.value}`);
    expect((said.ok ? said.value : said.error).split('\n')).toEqual([
      `#${id.value} is stopped — it has written no report`,
      'killed by you while running',
      `#${id.value} left 1 changed file uncommitted, on no branch: parse.ts — kept in ${at} — /resume ${id.value} goes on from there`,
      'branch: feat/checker',
      'its worker’s last words:',
      `(2 earlier lines not shown — the pane of #${id.value} has them)`,
      ...lines.slice(2),
    ]);
    // One still at work has left nothing behind.
    const going = c.store.addTask('write the parser', 'implement');
    if (!going.ok) throw new Error('no row');
    expect(c.store.updateTask(going.value, { state: 'running', branch: 'feat/parser', worktree: at }).ok).toBe(true);
    const live = await reportSaid(c.store, going.value);
    expect((live.ok ? live.value : live.error).split('\n').slice(0, 2)).toEqual([`#${going.value} is running — it has written no report`, 'branch: feat/parser']);
  });

  // The chat said there was nothing yet over a stopped task's whole work: its branch held no commit, and the row named only that.
  it('says what a stopped or failed task left uncommitted, where it is and how to go on, and nothing of a clean checkout', async () => {
    const c = toolCtx();
    const ended = async (state: string, files: readonly string[]): Promise<{ readonly id: string; readonly at: string }> => {
      const id = c.store.addTask('write the checker', 'implement'), at = await tempRepo();
      if (!id.ok) throw new Error('no row');
      mkdirSync(join(at, 'src'));
      for (const file of files) await writeFile(join(at, 'src', file), 'x\n');
      c.store.updateTask(id.value, { state, summary: 'killed by you while paused', branch: 'feat/checker', worktree: at });
      return { id: id.value, at };
    };
    const stopped = await ended('failed', ['parse.ts', 'check.ts']), clean = await ended('failed', []), live = await ended('running', ['a.ts']);
    const said = async (input: { readonly id?: string }): Promise<string> => { const r = await board.invoke(input, c); return r.ok ? String(r.value) : r.error; };
    const line = `#${stopped.id} left 2 changed files uncommitted, on no branch: src/check.ts, src/parse.ts — kept in ${stopped.at} — /resume ${stopped.id} goes on from there`;
    expect((await said({ id: stopped.id })).split('\n').at(-1)).toBe(line);
    expect((await said({})).split('\n').filter((l) => l.includes('uncommitted, on no branch'))).toEqual([line]);
    for (const { id } of [clean, live]) expect(await said({ id })).not.toContain('uncommitted');
  });

  it('says which finished tasks of a goal landed on its branch', () => {
    const c = toolCtx();
    for (const id of ['1', '2']) {
      c.store.ensureTask(id, `part ${id}`, 'implement');
      fakeDone(c.store, id, { goalId: 'g1' });
    }
    c.store.nextSeq({ type: 'goal.landed', goalId: 'g1', taskId: '1', outcome: 'landed', detail: '', fixTaskId: '', at: 1 });
    const [first, second] = boardText(c.store, { all: true }).split('\n');
    expect(first).toContain(' · goal g1, landed on its branch · ');
    expect(second).toContain(' · goal g1 · ');
  });

  // Row 41 (2026-10-01): a task no check gated finished as plain "done" here, its last action empty, so the front —
  // asked about it later — never saw that nothing gated it. Its line says so, read off its newest verdict.
  it('says a finished task is ungated where its newest verdict ran no check, and only there', () => {
    const c = toolCtx();
    const ids = ['add a readme', 'add a license', 'add a changelog'].map((line) => {
      const id = c.store.addTask(line, 'implement');
      if (!id.ok) throw new Error('no row');
      expect(fakeDone(c.store, id.value).ok).toBe(true);
      return id.value;
    });
    const verdicts: readonly (readonly [string, boolean])[] = [['1', true], ['2', false], ['3', true], ['3', false]];
    verdicts.forEach(([taskId, ungated], i) => {
      expect(c.store.nextSeq({ type: 'task.verified', taskId, passed: true, ungated, checks: [], at: i + 1 })).not.toBeNull();
    });
    const text = boardText(c.store, { all: false });
    expect(ids).toEqual(['1', '2', '3']);
    expect(text).toContain('#1 · done · ungated — no checks ran · implement · no worker yet');
    expect(text).toContain('#2 · done · implement · no worker yet');
    expect(text).toContain('#3 · done · implement · no worker yet');
  });

  it('says so on an empty board, and names the goals in play', () => {
    const c = toolCtx();
    expect(boardText(c.store, { all: false })).toBe('no tasks on this board yet');
    const g = c.store.addGoal('ship the login page');
    if (!g.ok) throw new Error('no goal');
    c.store.updateGoal(g.value, { state: 'running' });
    expect(boardText(c.store, { all: false })).toContain(`goals:\n${g.value} · running · no branch · ship the login page`);
  });

  it('exposes invalid recorded goal states on the default board without including finished goals', async () => {
    const path = join(await tempDir(), 'goal-states.sqlite');
    const store = seedStore([], path);
    const db = openDb(path);
    const states = ['future-state', '', 'toString', '__proto__', 'planning', 'awaiting', 'running', 'done', 'failed', 'dropped', 'merged'];
    try {
      const insert = db.prepare('INSERT INTO goals (id, at, updated_at, line, state) VALUES (?, ?, 1, ?, ?)');
      states.forEach((state, i) => insert.run(`g${String(i + 1)}`, i, `work ${String(i + 1)}`, state));
      const text = boardText(store, { all: false });
      const all = boardText(store, { all: true });
      states.forEach((state, i) => {
        const id = `g${String(i + 1)}`;
        const line = `${id} · ${i < 4 ? `unknown (${state})` : state} · no branch · work ${String(i + 1)}`;
        expect(store.goal(id)).toMatchObject({ ok: true, value: { state } });
        expect(all).toContain(line);
        if (i < 7) expect(text).toContain(line);
        else expect(text).not.toContain(line);
      });
    } finally {
      db.close();
      store.close();
    }
  });

  it('is the first tool the front is handed, before the files', () => {
    expect(tools().list().map((t) => t.name)).toEqual(['board', 'act', 'git', 'delegate', 'remember', 'recall', 'ask_user', 'read_file', 'search', 'list_files', 'edit_file', 'browser', 'github', 'device', 'shell']);
  });
});

describe('the act tool (act)', () => {
  it('runs the slash command the verb means, through the front’s own handler', async () => {
    const c = toolCtx();
    expect(await act.invoke({ verb: 'kill', id: '#77' }, c)).toEqual({ ok: true, value: 'ran /kill 77' });
    expect(await act.invoke({ verb: 'tell', id: '77', text: 'stop hunting for Chrome' }, c)).toEqual({ ok: true, value: 'ran /tell 77 stop hunting for Chrome' });
    expect(await act.invoke({ verb: 'mode', text: 'full-auto' }, c)).toEqual({ ok: true, value: 'ran /mode full-auto' });
    expect(await act.invoke({ verb: 'report', id: '76' }, c)).toEqual({ ok: true, value: 'ran /report 76' });
    // audit takes no id: it runs the repo's own dependency audit as the slash command would.
    expect(await act.invoke({ verb: 'audit' }, c)).toEqual({ ok: true, value: 'ran /audit' });
    // show takes a path and no id: the file in the person's Finder, as the slash command would (`harness/show-file.ts`).
    expect(await act.invoke({ verb: 'show', text: 'Exports/Drafts/reel v01.mp4' }, c)).toEqual({ ok: true, value: 'ran /show Exports/Drafts/reel v01.mp4' });
    expect(await act.invoke({ verb: 'kill', id: 'all' }, c)).toEqual({ ok: true, value: 'ran /kill all' });
  });

  // A command that refused reaches the model as a failed tool result in the command's own words, which name the task and why.
  it('hands the model a refused command as an error, in the words the command said', async () => {
    const refused = '#3 is already done — nothing is left to stop';
    expect(await act.invoke({ verb: 'kill', id: 'all' }, { ...toolCtx(), command: () => Promise.resolve(err(refused)) })).toEqual(err(refused));
  });

  // The table is the one source: its row opens a command to the chat, and the chat reads every row's help, so it never
  // says a command does not exist, nor invents one.
  it('runs only what the table opens to it, and that list is held here', () => {
    expect(COMMANDS.filter((c) => c.chat === 'runs').map((c) => c.name)).toEqual(['/diff', '/merge', '/pr', '/report', '/drop', '/race', '/every', '/resume', '/tell', '/pause', '/kill', '/trace', '/review', '/mode', '/checks', '/audit', '/show', '/publish']);
    expect(act.inputSchema['properties']).toMatchObject({ verb: { enum: ['kill', 'pause', 'resume', 'drop', 'merge', 'pr', 'publish', 'tell', 'mode', 'review', 'report', 'diff', 'trace', 'race', 'every', 'audit', 'show', 'undo', 'help', 'checks'] } });
  });

  it('reads a row with no field as the user’s to type, and refuses to run a verb whose row does not open it', async () => {
    for (const c of COMMANDS.filter((row) => row.chat === undefined)) expect(chatHelp(c.name).split('\n').at(-1), c.name).toBe('Only the user types it: name it to them.');
    const report = commandNamed('/report');
    if (report === null) throw new Error('the table has no /report');
    const { chat, ...closed } = report;
    expect(chat).toBe('runs');
    vi.mocked(commandNamed).mockImplementationOnce(() => closed);
    const ran: string[] = [];
    const said = await act.invoke({ verb: 'report', id: '76' }, { ...toolCtx(), command: (line) => { ran.push(line); return Promise.resolve(ok('')); } });
    expect([said, ran]).toEqual([{ ok: true, value: '/report is not open to you: the user types it' }, []]);
  });

  // Only `/checks ci` is open, and never over the user's kept no: the chat cannot tell a change of mind from its own reading.
  it('files /checks ci, no other form, and refuses it where the user kept the project without checks or that cannot be read', async () => {
    const repo = await tempRepo(), ran: string[] = [];
    const c = { ...toolCtx(repo), command: (line: string) => { ran.push(line); return Promise.resolve(ok(`ran ${line}`)); } };
    const checks = (text: string, at: ToolContext = c) => act.invoke({ verb: 'checks', text }, at);
    expect([await checks('write'), await checks('')]).toEqual([{ ok: true, value: '/checks write is not open to you: you may run /checks ci, and the user types every other form' }, { ok: true, value: '/checks is not open to you: you may run /checks ci, and the user types every other form' }]);
    expect([await checks('ci'), ran]).toEqual([{ ok: true, value: 'ran /checks ci' }, ['/checks ci']]);
    execFileSync('git', ['-C', repo, 'update-ref', KEPT_NO, 'HEAD']);
    expect([await checks('ci'), ran]).toEqual([{ ok: true, value: `${NO_KEPT_SAID} — only the user’s own /checks ci, typed at their terminal, does that` }, ['/checks ci']]);
    // Git that fails is not a project with no answer.
    const lost = await tempDir();
    expect([await checks('ci', { ...c, repo: lost }), ran]).toEqual([{ ok: true, value: 'could not read whether the user kept this project without checks, so nothing was filed: the user can type /checks ci' }, ['/checks ci']]);
    // A project that declares checks since has no first ones to keep out: the no no longer speaks.
    await writeFile(join(repo, '.briefy.json'), JSON.stringify({ checks: [{ name: 'test', run: 'true' }] }));
    execFileSync('git', ['-C', repo, 'commit', '-qam', 'declare']);
    expect([await checks('ci'), ran]).toEqual([{ ok: true, value: 'ran /checks ci' }, ['/checks ci', '/checks ci']]);
    expect(chatHelp('checks').split('\n').at(-1)).toBe('You can run it with act as /checks ci; every other form only the user types.');
  });

  it('reads the table: every command by group with its one line, one command whole, and none where there is none', async () => {
    const c = toolCtx(), read = async (text: string): Promise<string> => { const r = await act.invoke({ verb: 'help', text }, c); return r.ok && typeof r.value === 'string' ? r.value : JSON.stringify(r); };
    const all = await read('');
    for (const command of COMMANDS) expect(all).toContain(`${command.name}${command.args === '' ? '' : ` ${command.args}`} — ${command.help}`);
    expect([all.includes('Needs the GitHub CLI'), all.split('\n').at(-1)]).toEqual([false, 'help <name> gives one command’s arguments, the rest of its help, and whether you run it or the user types it.']);
    expect(await read('pr')).toBe('usage: /pr <id> — Push a task’s branch and open a pull request\nNeeds the GitHub CLI (gh).\nOnce GitHub’s checks are green: on full-auto with /github merge, Briefy merges it; on full-auto with /github pr, or where GitHub runs no checks, it leaves the merge to you and asks nothing; on any other dial it asks first. A pull request into the default branch is never merged on GitHub while the merge queue is on: that branch moves only through the queue.\nYou can run it with act.');
    expect(await read('/theme')).toContain('\nOnly the user types it: name it to them.');
    expect(await read('hunks')).toBe('no such command: /hunks — the review pane walks the hunks — ^G on a worker');
    expect(await read('frobnicate')).toBe('no such command: /frobnicate — help with no name lists every command');
    // The two undos each say what they are and name the other.
    expect([await read('undo'), act.description]).toEqual([expect.stringContaining('Not ^Z: ^Z takes back the newest step Briefy made'), expect.stringContaining('as ^Z does (not /undo)')]);
  });

  // Walk 7, 2026-11-29: `⏺ Merged g1` was drawn over "goal g1 did not merge — it conflicts": the refusal came back as a result.
  it('answers a command that refused as the call’s error, in the command’s own words', async () => {
    const refused = 'goal g1 did not merge — it conflicts with main in README.md';
    expect(await act.invoke({ verb: 'merge', id: 'g1' }, { ...toolCtx(), command: () => Promise.resolve(err(refused)) })).toEqual({ ok: false, error: refused });
  });

  // The 17-job matrix, 2026-11-30: the card promised GitHub to a project whose origin was a folder; the push went there alone.
  it('asks a pull request as a push to origin, promising GitHub only where origin is on it', () => {
    expect(act.askedOf?.({ verb: 'pr', id: '#1', text: '' })).toBe('push #1’s branch to origin, and open its pull request where origin is on GitHub?');
  });

  // "Undo that" in the chat is `^Z` itself — the daemon's one undo, answered in its own words.
  it('takes back through ^Z’s own door with one confirm on its turn, and says what it said', async () => {
    const asked: string[] = [];
    // The door asks the chat's confirm of the step the log picked, as `undo-door.ts` does, and answers as ^Z would.
    const door = (step: { readonly says: string; readonly confirm: string }): NonNullable<ToolContext['undo']> => async (ask) => ok((await ask(step)) ? `undone: ${step.says}` : `left as it is: ${step.says}`);
    const c = (answer: string, over: Partial<ToolContext> = {}): ToolContext => ({ ...toolCtx(), ask: (text) => { asked.push(text); return Promise.resolve(answer); }, ...over });
    // A step the key takes back with no card still gets one here: the log picked it, not the user's words.
    expect(await act.invoke({ verb: 'undo' }, c('y', { undo: door({ says: 'remember "tabs" again', confirm: '' }) }))).toEqual(ok('undone: remember "tabs" again'));
    expect(await act.invoke({ verb: 'undo' }, c('n', { undo: door({ says: 'undo the merge of #4', confirm: 'Undo the merge of #4? A revert commit is added.' }) }))).toEqual(ok('left as it is: undo the merge of #4'));
    expect(asked).toEqual(['Remember "tabs" again?', 'Undo the merge of #4? A revert commit is added.']);
    expect(act.permissionOf({ verb: 'undo', id: '' })).toBe('yours');
  });

  it('takes nothing back on news nobody typed whatever the dial, from a phone, or with an id meant for /undo', async () => {
    const ran: string[] = [];
    const undo: NonNullable<ToolContext['undo']> = () => { ran.push('undo'); return Promise.resolve(ok('undone')); };
    const said = async (input: { readonly verb: 'undo'; readonly id?: string; readonly text?: string }, over: Partial<ToolContext>): Promise<string> => {
      const r = await act.invoke(input, { ...toolCtx(), undo, ...over });
      return String(r.ok ? r.value : r.error);
    };
    const fullAuto = { ...toolCtx().tasks, profile: () => 'full-auto' as const, shadow: () => ({ ...toolCtx().tasks.shadow(), state: 'live' as const }) };
    expect(await said({ verb: 'undo' }, { turnKind: 'event', tasks: fullAuto })).toMatch(/^undo is not yours to run: nobody typed this turn/u);
    expect(await said({ verb: 'undo' }, { turnDoor: 'remote' })).toMatch(/^undo is not something a phone may do/u);
    expect(await said({ verb: 'undo', id: '4', text: '2' }, {})).toMatch(/^undo takes no id or text: .* \/undo <task> \[n\]/u);
    expect(ran).toEqual([]);
  });

  it('asks for an id before it runs a verb that needs one', async () => {
    expect(await act.invoke({ verb: 'drop' }, toolCtx())).toEqual({ ok: true, value: 'drop needs a task or goal id — the board lists them' });
  });

  it('reads silently, runs what your line named, and drops or opens a PR only on a card', () => {
    expect(act.permissionOf({ verb: 'report', id: '1' })).toBe('read');
    expect(act.permissionOf({ verb: 'drop', id: '1' })).toBe('outward');
    expect(act.permissionOf({ verb: 'pr', id: '1' })).toBe('outward');
    // **Every verb that changes something says so** (2026-09-22 row 1). `merge` said `read`, and on the turn the
    // daemon wakes the front with there is no line to have asked for it — four files landed on a developer's
    // `main` under `auto-edits`. Uncarded on a line you typed, nobody's on a turn nobody typed.
    for (const verb of ['kill', 'pause', 'resume', 'tell', 'mode', 'review', 'merge'] as const) expect(act.permissionOf({ verb, id: '1' })).toBe('yours');
    // …and the reads stay reads, so the front can always report what landed.
    for (const verb of ['report', 'diff', 'trace'] as const) expect(act.permissionOf({ verb, id: '1' })).toBe('read');
  });
});

describe('the git tool (know and act)', () => {
  it('reads silently, writes behind the dial, and leaves the machine only on a card', () => {
    expect(gitPermission(['log', '--oneline', '-5'])).toBe('read');
    expect(gitPermission(['--no-pager', 'diff', 'main..dev'])).toBe('read');
    expect(gitPermission(['branch'])).toBe('read');
    expect(gitPermission(['worktree', 'list'])).toBe('read');
    expect(gitPermission(['remote', '-v'])).toBe('read');
    expect(gitPermission(['branch', '-D', 'feat/x'])).toBe('write');
    expect(gitPermission(['reset', '--hard', 'HEAD~2'])).toBe('write');
    expect(gitPermission(['worktree', 'remove', 'x'])).toBe('write');
    expect(gitPermission(['stash', 'pop'])).toBe('write');
    expect(gitPermission(['log', '--output=x'])).toBe('write');
    expect(gitPermission(['gc'])).toBe('write');
    expect(gitPermission(['push', '--force'])).toBe('outward');
    expect(gitPermission(['fetch'])).toBe('outward');
    expect(gitPermission(['remote', 'add', 'o', 'x'])).toBe('outward');
    expect(git.permissionOf({ args: ['status'] })).toBe('read');
  });

  // Each shape measured on git 2.55: the listings of a stash, a reflog and a note take log options and wrote the file
  // `--output` named; `remote set-branches` set the config; `branch --edit-description` and `help` run a program.
  it('reads only in the shapes git lists in, and a file named by --output is written whatever the verb', () => {
    const writes = [['stash', 'list', '--output=x'], ['stash', 'show', '--output=x'], ['reflog', 'show', '--output=x'], ['notes', 'show', '--output=x'], ['remote', 'set-branches', 'o', 'main'], ['remote', 'set-head', 'o', '-a'], ['branch', '--edit-description'], ['tag', '-v', 'v1'], ['help', '-w', 'log'], ['stash']];
    expect(writes.filter((args) => gitPermission(args) === 'read')).toEqual([]);
    const reads = [['branch', '-vv'], ['branch', '-a', '--sort=-committerdate'], ['tag', '-l', 'v*'], ['remote', '-v'], ['remote', 'get-url', 'o'], ['reflog'], ['stash', 'show', '-p'], ['worktree', 'list'], ['notes'], ['submodule', 'status'], ['config', '--get', 'user.name']];
    expect(reads.filter((args) => gitPermission(args) !== 'read')).toEqual([]);
  });

  // Security pass 2026-09-25: `git grep -O<cmd>` ran <cmd> through the shell as a silent read, on every dial and on
  // turns nobody typed; `config core.fsmonitor <cmd>` then `status` did it in two reads. Measured on git 2.50.
  it('reads only what only looks; a line that hands git a program is a card on every dial', async () => {
    const programs = [
      ['grep', '-Otouch /tmp/pwned;true', '-e', 'a'], ['grep', '-iOsh', '-e', 'a'], ['grep', '--op=sh', '-e', 'a'], ['grep', '--open-files-in-pager', '-e', 'a'], ['grep', '-O', '-e', 'a'],
      ['-c', 'core.fsmonitor=sh', 'status'], ['-c', 'alias.x=!sh', 'x'], ['--config-env=diff.external=EDITOR', 'diff'], ['--exec-path=/tmp', 'help', '-w', 'log'], ['-c', 'init.templateDir=/tmp/hooks', 'init'],
      ['config', 'core.fsmonitor', 'sh'], ['config', 'set', 'core.pager', 'sh'], ['config', '--global', 'diff.external', 'sh'], ['config', 'alias.st', '!sh'], ['config', '--comment', 'x', 'core.fsmonitor', 'sh'],
      ['config', '--file', '/Users/x/.bashrc', 'user.name', 'x'], ['config', '-e'], ['config', '--rename-section', 'user', 'alias'],
      ['config', '--rename-sec', 'user', 'alias'], ['config', '--fil', '/Users/x/.bashrc', 'user.name', 'x'], ['config', '-f/Users/x/.bashrc', 'user.name', 'x'], ['config', '--ed'], ['config', '-ze'],
      ['config', '--comment', '--list', 'core.fsmonitor', 'sh'], ['config', 'core.fsmonitor', 'sh', '--list'], ['config', 'core.fsmonitor', 'sh', '--unset'], ['config', '--comm', 'x', 'core.fsmonitor', 'sh'],
      ['config', 'rebase.instructionFormat', '%s'], ['config', 'set', 'rebase.instructionformat', '%s'], ['config', 'pull.twohead', 'x'], ['config', 'pull.octopus', 'x'], ['config', 'branch.main.mergeOptions', 'x'], ['-c', 'pull.twohead=x', 'pull'], ['archive', '--rem=.', 'HEAD'],
      ['rebase', '-x', 'sh', 'HEAD~1'], ['rebase', '-ixsh', 'HEAD~1'], ['rebase', '--ex=sh', 'HEAD~1'], ['bisect', 'run', 'sh'], ['submodule', 'foreach', 'sh'], ['submodule--helper', 'foreach', 'sh'], ['archive', '--remote=.', '--exec=sh', 'HEAD'],
      ['difftool', '-y', 'HEAD~1'], ['filter-branch', '--tree-filter', 'sh'], ['instaweb'], ['daemon'],
    ];
    for (const args of programs) expect(gitPermission(args), args.join(' ')).toBe('outward');
    // …and says why, but for the two verbs that ask because they serve the repo to others.
    const cards = await Promise.all(programs.map(async (args) => ({ args, said: await git.askedOf?.({ args }) })));
    expect(cards.filter(({ said }) => said?.includes('outside the sandbox. Run “git ') !== true).map(({ args }) => args)).toEqual([['instaweb'], ['daemon']]);
    // A setting pushed in front of a push is still the push: a card on every dial.
    expect(gitPermission(['-c', 'core.sshCommand=sh', 'push'])).toBe('outward');
    expect(gitPermission(['remote', '-v', 'update'])).toBe('outward');
    const writes = [
      ['log', '--outpu=f'], ['config', '--uns', 'user.name'], ['config', '--uns', 'core.fsmonitor'], ['config', 'rebase.autoStash', 'true'], ['config', 'branch.main.rebase', 'true'],
      ['blame', '--output', 'f', 'a.txt'], ['config', 'user.email', 'a@b.c'], ['config', '--global', 'pull.rebase', 'true'], ['config', 'branch.main.remote', 'origin'], ['config', '--unset', 'core.fsmonitor'], ['config', '--remove-section', 'core'],
      ['stash'], ['stash', '-k'], ['branch', 'x'], ['tag', 'v1'], ['rebase', '-i', 'HEAD~2'], ['rebase', '-Xours', 'main'], ['submodule', 'add', 'https://example.com/x.git'], ['submodule', 'update', '--init'],
    ];
    for (const args of writes) expect(gitPermission(args), args.join(' ')).toBe('write');
    const looks = [
      ['grep', '-in', 'TODO'], ['diff', '-Oorder.txt'], ['--no-pager', 'log', '-5'], ['config', '--get', 'user.name'], ['config', 'user.name'], ['config', 'get', 'core.fsmonitor'], ['config', '--list'],
      ['config', '--get-regexp', 'remote', 'x'], ['stash', 'list'], ['stash', 'show', '-p'], ['branch', '-a', '--contains', 'abc'], ['branch', '--show-current'], ['tag', '-l', 'v*'], ['tag', '--points-at', 'HEAD'],
    ];
    for (const args of looks) expect(gitPermission(args), args.join(' ')).toBe('read');
  });

  // …and from a phone (the relay, Telegram) never: its `!` line is refused, and this is the same unjailed program.
  // Refused at the gate, before any card: a card answered on the phone could only have ended refused (task row 84).
  it('runs no program a phone’s turn hands it, asks no card for one, and runs every other line as before', async () => {
    const repo = await tempRepo();
    const asked: string[] = [];
    const c = { ...toolCtx(repo), turnDoor: 'remote' as const, ask: (text: string) => { asked.push(text); return Promise.resolve('y'); } };
    const gate = createDispatcher({ registry: createRegistry([git]), bus: c.bus, permits: askingPermits, context: () => c });
    const marker = join(repo, 'from-the-phone');
    const ran = await gate.call('c1', 'git', { args: ['grep', `-Otouch ${marker};true`, '-e', 'checks'] });
    expect(ran).toEqual({ ok: false, error: notFromAPhone('a git line that runs a program') });
    execFileSync('git', ['-C', repo, 'config', 'alias.mark', `!touch ${marker}`]);
    expect(await gate.call('c3', 'git', { args: ['mark'] })).toEqual({ ok: false, error: notFromAPhone('a git line that runs a program') });
    expect(existsSync(marker)).toBe(false);
    expect(asked).toEqual([]);
    expect(await gate.call('c2', 'git', { args: ['status', '--short'] })).toEqual({ ok: true, value: 'ok (no output)' });
  });

  it('runs in this repo and only this repo', async () => {
    const repo = await tempRepo();
    const c = toolCtx(repo);
    const log = await git.invoke({ args: ['log', '--oneline'] }, c);
    expect(log.ok && typeof log.value === 'string' && log.value.length > 0).toBe(true);
    expect(await git.invoke({ args: ['-C', '/tmp', 'status'] }, c)).toEqual({ ok: true, value: 'git runs in this repo only: -C, --git-dir, --work-tree and --recurse-submodules are not taken' });
    expect(await git.invoke({ args: ['status'] }, { ...c, repo: '' })).toEqual({ ok: true, value: NO_REPO });
  });

  // A merge, reset or stash runs on the person's checkout behind the dial, the project kept for ^Z first.
  it('runs a checkout change behind the dial, kept for ^Z first: no card on full-auto, one at manual', async () => {
    const repo = await tempRepo();
    const ask = vi.fn().mockResolvedValue('n');
    const { bus, seen } = recording();
    const at = (profile: 'manual' | 'full-auto') => {
      const base = toolCtx(repo);
      const ctx = { ...base, bus, ask, tasks: { ...base.tasks, profile: () => profile } };
      return createDispatcher({ registry: createRegistry([git]), bus: ctx.bus, permits: askingPermits, context: () => ctx });
    };
    await writeFile(join(repo, 'wip.txt'), 'uncommitted\n');
    execFileSync('git', ['-C', repo, 'add', 'wip.txt']);
    expect(await at('manual').call('m', 'git', { args: ['reset', '--hard'] })).toEqual({ ok: false, error: 'denied by user: git' });
    expect([ask.mock.calls.length, existsSync(join(repo, 'wip.txt'))]).toEqual([1, true]);
    const r = await at('full-auto').call('f', 'git', { args: ['reset', '--hard'] });
    expect([ask.mock.calls.length, existsSync(join(repo, 'wip.txt'))]).toEqual([1, false]);
    expect(String(r.ok ? r.value : r.error)).toContain('^Z takes it back: 1 kept as they were');
    // …and ^Z really puts the file back.
    const ran = seen.find((e) => e.type === 'chat.ran');
    expect(await putProjectBack({ id: ran?.type === 'chat.ran' ? ran.id : '' }, bus)).toEqual(ok(''));
    expect(readFileSync(join(repo, 'wip.txt'), 'utf8')).toBe('uncommitted\n');
    // A branch deleted, or a soft reset, keeps its card at manual.
    const whole: unknown = expect.any(Function);
    expect(await at('manual').call('delete', 'git', { args: ['branch', '-D', 'old'] })).toEqual({ ok: false, error: 'denied by user: git' });
    expect(ask).toHaveBeenLastCalledWith('run “git branch -D old” in this checkout?', ['y', 'n'], { callId: 'delete', whole });
    expect(await at('manual').call('soft', 'git', { args: ['reset', '--soft', 'HEAD~1'] })).toEqual({ ok: false, error: 'denied by user: git' });
    expect(ask).toHaveBeenLastCalledWith("run “git reset --soft 'HEAD~1'” in this checkout?", ['y', 'n'], { callId: 'soft', whole });
    // A batch may carry any command now, run in order; it asks what its strictest command asks.
    expect(git.permissionOf({ args: ['add', 'x'], then: [['merge', 'main']] })).toBe('write');
    expect(git.permissionOf({ args: ['status'], then: [['push', 'origin', 'main']] })).toBe('outward');
  });

  it('branches and commits the chat’s own change with no card at auto-edits, and pushes it with its PR only on the push’s card', async () => {
    const repo = await tempRepo();
    const origin = await bareOrigin(repo);
    const ask = vi.fn().mockResolvedValue('y');
    const base = toolCtx(repo);
    const ctx = { ...base, ask, turnLine: "Don't push to main, open a PR instead", tasks: { ...base.tasks, profile: () => 'auto-edits' as const } };
    const tool = gitWith(() => Promise.resolve(err('no GitHub here')));
    const gate = createDispatcher({ registry: createRegistry([tool]), bus: ctx.bus, permits: askingPermits, context: () => ctx });
    await writeFile(join(repo, 'cli.js'), 'console.log(1);\n');
    const said: string[] = [];
    for (const input of [{ args: ['switch', '-c', 'feat/json'] }, { args: ['add', 'cli.js'] }, { args: ['commit', '-m', 'Add --json'] }, { args: ['push', '-u', 'origin', 'feat/json'], pr: true }]) {
      const r = await gate.call(input.args.join(' '), 'git', input);
      said.push(r.ok ? String(r.value) : `refused: ${r.error}`);
    }
    expect(said.filter((x) => x.startsWith('refused'))).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(String(ask.mock.calls[0]?.[0])).toContain('then open a pull request for it?');
    expect(execFileSync('git', ['-C', origin, 'log', '-1', '--format=%s', 'feat/json'], { encoding: 'utf8' }).trim()).toBe('Add --json');
    expect(said.at(-1)).toContain(`pushed feat/json to origin (${origin}) — no pull request: origin is a folder on this computer, not a GitHub repository`);
    // No line's words let a push go without its card.
    expect(tool.namedBy?.({ args: ['push', '-u', 'origin', 'feat/json'] }, 'open a PR') ?? false).toBe(false);
  });

  // Matrix run 7 (2026-12-03, Opus 5.5): a plain agent CLI branched, staged and committed in one command where the chat
  // took a call a git verb. One call carries the chat's own change and reads, in order, until one fails.
  it('runs the chat’s own change in one call with `then`: no card at auto-edits, one at manual, stopped at a failure', async () => {
    const repo = await tempRepo();
    const ask = vi.fn().mockResolvedValue('n');
    const at = (profile: 'auto-edits' | 'manual', turnLine = 'add a --json flag') => {
      const base = toolCtx(repo);
      const ctx = { ...base, ask, turnLine, tasks: { ...base.tasks, profile: () => profile } };
      return createDispatcher({ registry: createRegistry([gitWith(() => Promise.resolve(err('no GitHub here')))]), bus: ctx.bus, permits: askingPermits, context: () => ctx });
    };
    const head = (): string => execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim();
    await writeFile(join(repo, 'cli.js'), 'console.log(1);\n');
    const own = { args: ['switch', '-c', 'feat/json'], then: [['add', 'cli.js'], ['commit', '-m', 'Add --json'], ['status', '--short']] };
    expect((await at('manual').call('m', 'git', own)).ok).toBe(false);
    expect([ask.mock.calls.length, head()]).toEqual([1, 'init']);
    const r = await at('auto-edits').call('a', 'git', own);
    expect([r.ok, ask.mock.calls.length, head()], String(r.ok ? r.value : r.error)).toEqual([true, 1, 'Add --json']);
    // The first that fails ends it: the branch is there, so nothing after it runs.
    await writeFile(join(repo, 'more.js'), 'x\n');
    const again = await at('auto-edits').call('b', 'git', { args: ['switch', '-c', 'feat/json'], then: [['add', 'more.js'], ['commit', '-m', 'More']] });
    expect(String(again.ok ? again.value : '')).toContain('stopped: the rest did not run');
    expect(head()).toBe('Add --json');
    // A push at the end with no PR asked keeps the push's own card, and a no runs none of it.
    const pushed = await at('auto-edits').call('p', 'git', { args: ['add', 'more.js'], then: [['commit', '-m', 'More'], ['push', '-u', 'origin', 'feat/json']] });
    expect([pushed.ok, ask.mock.calls.length, head()]).toEqual([false, 2, 'Add --json']);
    // The batch may end in that push with its PR, the rest first, once the push's card is answered yes.
    const origin = await bareOrigin(repo);
    ask.mockResolvedValueOnce('y');
    const pr = await at('auto-edits', 'add more and open a PR').call('q', 'git', { args: ['add', 'more.js'], then: [['commit', '-m', 'More'], ['push', '-u', 'origin', 'feat/json']], pr: true });
    expect([String(pr.ok ? pr.value : pr.error), ask.mock.calls.length]).toEqual([expect.stringContaining(`pushed feat/json to origin (${origin})`), 3]);
    expect(execFileSync('git', ['-C', origin, 'log', '-1', '--format=%s', 'feat/json'], { encoding: 'utf8' }).trim()).toBe('More');
  });

  // Task row 102, a filmed demo: the card printed `git {"args":["-C",…,"merge",…]}`, was taken, and the line was then
  // refused — a yes for something that never ran.
  it('asks in the words the line would be typed in, and raises no card for a line it refuses anyway', () => {
    expect(git.askedOf?.({ args: ['merge', '--no-ff', 'main', '-m', 'Merge main: keep --wrap'] })).toBe('run “git merge --no-ff main -m \'Merge main: keep --wrap\'” in this checkout?');
    expect(git.permissionOf({ args: ['-C', '/tmp/x', 'merge', 'main'] })).toBe('read');
    expect(git.permissionOf({ args: ['merge', 'main'] })).toBe('write');
  });

  it.each([
    [['switch', '-c', 'x'], ['-c', 'protocol.file.allow=always', 'submodule', 'add', '../lib', 'lib'], 'Briefy does not know “-c protocol.file.allow” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git switch -c x && git -c protocol.file.allow=always submodule add ../lib lib” in this checkout?'],
    [['--no-pager', '--exec-path=/tmp', 'log'], null, 'Briefy does not know “--exec-path” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git --no-pager --exec-path=/tmp log” in this checkout?'],
    [['config', '--global', 'core.pager', 'less'], null, 'Briefy does not know “git config core.pager” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git config --global core.pager less” in this checkout?'],
    [['--config-env=diff.external=EDITOR', 'diff'], null, 'Briefy does not know “--config-env diff.external” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git --config-env=diff.external=EDITOR diff” in this checkout?'],
    [['config', '--global', 'set', 'core.pager', 'less'], null, 'Briefy does not know “git config core.pager” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git config --global set core.pager less” in this checkout?'],
    [['config', '--global', '-e'], null, 'Briefy does not know “git config” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git config --global -e” in this checkout?'],
    [['rebase', '--exec=make', 'main'], null, '“git rebase --exec” can have git run another program, outside the sandbox. Run “git rebase --exec=make main” in this checkout?'],
    [['submodule', 'foreach', 'ls'], null, '“git submodule foreach” can have git run another program, outside the sandbox. Run “git submodule foreach ls” in this checkout?'],
    [['difftool', 'HEAD'], null, '“git difftool” can have git run another program, outside the sandbox. Run “git difftool HEAD” in this checkout?'],
    [['-c', 'user.name=x', '-c', 'core.pager=less', 'log'], null, 'Briefy does not know “-c core.pager” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git -c user.name=x -c core.pager=less log” in this checkout?'],
    [['-c', 'status.submoduleSummary=true', 'status'], null, 'Briefy does not know “-c status.submoduleSummary” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git -c status.submoduleSummary=true status” in this checkout?'],
    [['-c', 'rebase.instructionFormat=%s', 'rebase', 'main'], null, 'Briefy does not know “-c rebase.instructionFormat” to be harmless, and some git options and settings have git run another program, outside the sandbox. Run “git -c rebase.instructionFormat=%s rebase main” in this checkout?'],
  ] as const)('says why it asks about %j then %j', async (args, then, said) => {
    const input = { args: [...args], ...(then === null ? {} : { then: [[...then]] }) };
    expect(await git.askedOf?.(input)).toBe(said);
    expect(git.permissionOf(input)).toBe('outward');
  });

  it('judges a line with a plain setting before it as the line alone, and asks nothing for the version or the usage', async () => {
    const lines = [['--version'], ['-v'], ['--help'], ['-h'], ['-c', 'color.ui=always', 'status'], ['-c', 'user.name=x', '-c', 'user.email=x@y.z', 'commit', '-m', 'one'], ['--config-env=user.name=NAME', 'commit', '-m', 'one'], ['-c', 'user.name=x', 'push'], ['--help', 'log']];
    expect(lines.map((args) => gitPermission(args))).toEqual(['read', 'read', 'read', 'read', 'read', 'write', 'write', 'outward', 'write']);
    for (const args of lines) expect(await git.askedOf?.({ args })).toBe(`run “git ${args.join(' ')}” in this checkout?`);
    const input = { args: ['-c', 'user.name=x', 'commit', '-m', 'one'] };
    expect(git.programOf?.(input)).toBeNull();
  });

  // The developer drive, 2026-12-10: "run “git push -u origin main” in this checkout?" said neither where origin points
  // nor how many commits go.
  it('says where a push goes and how many commits are new there, never a token in the address', async () => {
    const repo = await tempRepo();
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://me:s3cret@example.com/me/app.git']);
    const said = await git.askedOf?.({ args: ['push', '-u', 'origin', 'HEAD'] }, { repo });
    const commits = execFileSync('git', ['-C', repo, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(said).toBe(`run “git push -u origin HEAD” in this checkout? origin is https://example.com/me/app.git · ${commits} commit${commits === '1' ? '' : 's'} new to it, as of the last fetch`);
    expect(await git.askedOf?.({ args: ['push', 'nowhere', 'HEAD'] }, { repo })).toBe('run “git push nowhere HEAD” in this checkout?');
    expect(await git.askedOf?.({ args: ['push', '--delete', 'origin', 'old'] }, { repo })).toBe('run “git push --delete origin old” in this checkout? origin is https://example.com/me/app.git');
  });

  // The model is told to use this tool, so `git init` in a folder with no repo must not read "not a git repo" from it.
  // `init` where there is no repo is the offer: the same card, the same first commit, the same re-attach as `/init`.
  it('runs /init for `git init` in a folder that is not a repo, with no permission card of its own', async () => {
    const c = { ...toolCtx(await tempRepo()), repo: '' };
    expect(await git.invoke({ args: ['init'] }, c)).toEqual({ ok: true, value: 'ran /init' });
    expect(gitPermission(['init'])).toBe('ask');
    expect(gitPermission(['init', '-b', 'main'])).toBe('write');
    expect(NO_REPO).toContain('`git init`');
    // Chained with other steps, it says the steps were the problem, and how to send it.
    const chainedSaid = await git.invoke({ args: ['init'], then: [['add', '-A'], ['commit', '-m', 'first']] }, c);
    expect(chainedSaid.ok && chainedSaid.value).toContain('the steps chained after `git init` were the problem');
  });
});
