// Lines answered from the store against lines handed to a model, through the real turn — the filter's own corpus
// is `front-self.test.ts` — and the commands whose words a question shares. Both mistakes are expensive in
// different ways: a state question sent to a model costs a turn, an ordinary git question answered from the
// store comes back as a status line, so the two halves are tested together.
import { describe, expect, it, vi } from 'vitest';
import { compileMemory } from '../memory/compile.js';
import { forOwner } from '../memory/curator.js';
import { offlineFront, turnText } from './fixture.js';
import { fakeDone, fakeWorkerDone } from './completion-fixture.js';
import { NO_INSTALLED_CHAT } from '../providers/logins.js';
import { commandNamed, COMMANDS } from '../core/commands.js';
import { EFFORTS, FAST_WORDS, OWN_EFFORT } from './effort.js';
import { PROFILES } from './modes.js';
import { SUGGEST_MODES } from './suggest-mode.js';
import { KEPT_DOORS } from '../browser/backend.js';
import { gh } from './gh.js';
import type { Stamped } from '../core/events.js';
import { EVERY, settingIn } from '../core/setting.js';
import { keepSetting } from '../core/config.js';
import { keep as keepLine } from '../memory/keep.js';
import { humanTokens } from '../core/front-format.js';
import { dayTokens } from './spend.js';
import { bootScripted, quietWorker } from '../evals/kit.js';
import * as sessions from '../providers/native-session.js';
import * as loginHomes from '../providers/login-homes.js';
import { CUT_OFF } from '../core/cut-off.js';
import { err, ok } from '../core/result.js';
import { keepPlan } from '../providers/chatgpt-plan.js';
import { execFileReply, planRecord } from '../providers/openai-fixture.js';
import * as processes from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as bins from '../providers/cli-bins.js';
import { tempDir } from '../workers/fixture.js';

vi.mock('node:child_process', { spy: true });
// Nothing in this file reaches GitHub: `gh` is a stand-in that keeps each call and refuses it.
const ghCalls = vi.hoisted((): string[][] => []);
vi.mock('./gh.js', () => ({ gh: (_cwd: string, args: readonly string[]) => { ghCalls.push([...args]); return Promise.resolve({ ok: false, error: 'no gh in a test' }); } }));

/** Nothing signed in, so a turn that reaches the chat says so in one recognisable sentence: that is how a test tells
 *  "the chat was asked" from "the store answered" without a vendor anywhere near it. What the chat answers where no
 *  model can is why there is no chat and the two ways on (`providers/logins.ts`). */
const OFFLINE = NO_INSTALLED_CHAT;

/** What a turn said, whichever way it went (`fixture.ts`, one owner). */
const text = turnText;
/** What a door that runs a command's line as it is answered: the words, or the refusal. */
const asIs = (said: Awaited<ReturnType<Awaited<ReturnType<typeof offlineFront>>['front']['settings']['line']>>): string => (said.ok ? said.value : said.error);

it('/chatgpt reports each live role’s login separately from the sealed plan', async () => {
  const b = await offlineFront();
  const selected = b.front.candidate;
  const profilePath = await tempDir();
  const probe = vi.spyOn(processes, 'execFile').mockImplementation(execFileReply(() => ({ code: 1, stderr: 'Not logged in' })));
  const profile = vi.spyOn(loginHomes, 'briefyCodexProfile').mockResolvedValue(ok(profilePath));
  const session = vi.spyOn(sessions, 'nativeSession').mockResolvedValue(err('diagnostics must not start an owner'));
  const bin = vi.spyOn(bins, 'onPath').mockReturnValue('/not-run');
  const selectedRoles = [
    { role: 'front', model: 'codex-thread:gpt-5.6-luna', by: 'chosen for this role', why: 'saved' },
    { role: 'worker', model: 'codex-native', by: 'chosen for this role', why: 'saved' },
    { role: 'reviewer', model: 'codex-native', by: 'chosen for this role', why: 'saved' },
  ] as const;
  const roles = vi.spyOn(b.tasks, 'roles').mockReturnValue(selectedRoles.slice(1));
  try {
    const unsigned = text(await b.front.run('/chatgpt'));
    expect(unsigned).toContain('Sealed ChatGPT plan: not signed in');
    expect(unsigned).toContain(`✗ worker: codex-native — private profile ${profilePath} · signed out`);
    expect(unsigned).toContain(`CODEX_HOME=${profilePath}`);
    expect(unsigned).not.toContain('briefy login chatgpt');
    expect(b.front.candidate).toBe(selected);
    probe.mockClear(); roles.mockClear();
    roles.mockReturnValue(selectedRoles);
    keepPlan(b.store, planRecord());
    const said = text(await b.front.run('/chatgpt'));
    expect(said).toContain('Sealed ChatGPT plan: signed in as you@example.com');
    expect(said).toContain('✓ front: codex-thread:gpt-5.6-luna — sealed ChatGPT plan');
    expect(said).toContain(`✗ worker: codex-native — private profile ${profilePath} · signed out`);
    expect(said).toContain('✗ reviewer: codex-native');
    expect(said).toContain(`CODEX_HOME=${profilePath}`);
    expect(probe).toHaveBeenCalledOnce();
    expect(session).not.toHaveBeenCalled();
    expect(roles).toHaveBeenCalledOnce();
    expect(b.front.candidate).toBe(selected);
  } finally {
    probe.mockRestore(); bin.mockRestore(); session.mockRestore(); profile.mockRestore(); roles.mockRestore(); await b.stop();
  }
});

/** An offline front, and every event it says. */
const heardFront = async (): Promise<{ readonly b: Awaited<ReturnType<typeof offlineFront>>; readonly seen: Stamped[] }> => {
  const b = await offlineFront();
  const seen: Stamped[] = [];
  b.bus.subscribe((e) => seen.push(e));
  return { b, seen };
};

// Briefy guesses no check: `/checks write` commits no checks it found — it is `/checks ci`'s other name, and files the
// task in which the agent declares them.
it('/checks write files the declare task, as /checks ci does, and commits nothing itself', async () => {
  const b = await offlineFront();
  const filed = vi.spyOn(b.front, 'file').mockResolvedValue('filed #1');
  try {
    expect([text(await b.front.run('/checks write')), text(await b.front.run('/checks ci'))]).toEqual(['filed #1', 'filed #1']);
    const [write, ci] = filed.mock.calls.map(([line]) => line);
    expect(write).toBe(ci);
    expect(write).toContain('Declare in .briefy.json the checks this repo runs (its CI, task runner or project files)');
    expect(write).toContain('Briefy runs these now: .briefy.json declares no checks.');
  } finally { filed.mockRestore(); await b.stop(); }
});

// The project's no to first checks is said where it explains why nothing asks: no checks declared, and the no kept.
it('/checks says a kept no only while the project declares no checks', async () => {
  const b = await offlineFront();
  const git = (...args: string[]): string => processes.execFileSync('git', ['-C', b.repo, ...args], { encoding: 'utf8' });
  try {
    expect(text(await b.front.run('/checks'))).not.toContain('you chose to keep this project without checks');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    git('update-ref', 'refs/briefy/declared-no', 'HEAD');
    expect(text(await b.front.run('/checks'))).toContain('you chose to keep this project without checks: a worker\'s first checks are kept out and not asked about; /checks ci adds them');
    // Checks written by hand since: the no no longer explains anything, and is not said.
    writeFileSync(join(b.repo, '.briefy.json'), JSON.stringify({ checks: [{ name: 'unit', run: 'true' }] }));
    git('add', '.briefy.json');
    git('commit', '-q', '-m', 'declare unit');
    expect(text(await b.front.run('/checks'))).not.toContain('you chose to keep this project without checks');
  } finally { await b.stop(); }
});

describe('a short status with details on request', () => {
  it('keeps text help short and reads the requested topic', async () => {
    const b = await offlineFront();
    try {
      expect(text(await b.front.run('/help')).split('\n')).toHaveLength(7);
      expect(text(await b.front.run('/help status'))).toContain('usage: /status [details]');
      expect(text(await b.front.run('/help all'))).toContain('/diff <id>');
      expect(text(await b.front.run('/help unknown'))).toContain('No help topic named unknown.');
    } finally { await b.stop(); }
  });

  // Walk 6, 2026-11-29: the rule was "kept #17", the next task was #17 too, and "/forget 17" stood beside "/merge 17".
  // Walk 7: `/forget 1`, meant for task #1, forgot memory m1 — a bare number now forgets nothing and names both forms.
  it('names a kept line m17, apart from task 17, and forgets nothing for a bare number', async () => {
    const b = await offlineFront();
    try {
      // Kept the way the chat model's `remember` tool keeps it.
      const keep = (rule: string): string => /^kept (m\d+) /u.exec(keepLine(b.curator, { text: rule, kind: 'rule', source: 'tool:t1' }))?.[1] ?? '';
      const ref = keep('never push to main');
      expect(ref).toMatch(/^m\d+$/u);
      expect(text(await b.front.run(`/why ${ref}`)).split('\n')[0]).toBe(`${ref} rule: never push to main`);
      expect(text(await b.front.run(`/forget ${ref}`))).toBe(`forgot ${ref} (rule): never push to main`);
      const again = keep('never deploy to cloudflare');
      const n = again.slice(1);
      expect(text(await b.front.run(`/forget ${n}`))).toBe(`nothing forgotten: ${n} names no memory — a kept line is ${again} (/forget ${again}); task #${n} goes with /drop ${n}`);
      expect(text(await b.front.run(`/forget #${n}`))).toContain('nothing forgotten');
      expect(text(await b.front.run(`/why ${again}`)).split('\n')[0]).toBe(`${again} rule: never deploy to cloudflare`);
      expect(text(await b.front.run('/forget m'))).toContain('usage: /forget');
    } finally { await b.stop(); }
  });

  it('answers /why for a task with its state, its reason and the merge its checks held back', async () => {
    const b = await offlineFront();
    try {
      const [task, elsewhere] = [b.store.addTask('add csv', 'implement'), b.store.addTask('other work', 'implement')];
      if (!task.ok || !elsewhere.ok) throw new Error('no rows');
      expect([fakeDone(b.store, task.value, { summary: 'csv export added' }).ok, b.store.updateTask(elsewhere.value, { repo: '/repos/elsewhere' }).ok]).toEqual([true, true]);
      expect(text(await b.front.run(`/why ${task.value}`))).toBe(`#${task.value} done: csv export added`);
      b.bus.emit({ type: 'merge.red', taskId: task.value, into: 'main', checks: ['test'] });
      expect(text(await b.front.run(`/why #${task.value}`))).toBe(`#${task.value} done: csv export added\nchecks: test red on the merge into main`);
      // Nothing opens a screen for these, so each is a refusal. A task's or a goal's number is never searched for as words.
      keepLine(b.curator, { text: 'answer on port 999 for g7', kind: 'rule', source: 'tool:t1' });
      for (const query of [elsewhere.value, '999', '#999', 'g7']) expect(await b.front.run(`/why ${query}`)).toEqual({ ok: false, error: `no task ${query} here` });
      expect(await b.front.run('/why zebra')).toMatchObject({ ok: false });
    } finally { await b.stop(); }
  });

  // The menu offers `/why` every task, whatever its state: a finished one is the case above.
  it.each(['queued', 'running', 'blocked', 'paused', 'merged', 'failed'] as const)('answers /why for a %s task, with and without a reason', async (state) => {
    const b = await offlineFront();
    try {
      const [plain, told] = [b.store.addTask('add csv', 'implement'), b.store.addTask('add json', 'implement')];
      if (!plain.ok || !told.ok) throw new Error('no rows');
      expect([b.store.updateTask(plain.value, { state }).ok, b.store.updateTask(told.value, { state, summary: 'the reason' }).ok]).toEqual([true, true]);
      expect([text(await b.front.run(`/why ${plain.value}`)), text(await b.front.run(`/why ${told.value}`))]).toEqual([`#${plain.value} ${state}`, `#${told.value} ${state}: the reason`]);
    } finally { await b.stop(); }
  });

  it('says the chat waits on your card, though no task runs', async () => {
    const b = await offlineFront();
    try {
      void b.asker.ask('Which model answers in this folder?\nPick one.', ['codex', 'local'], {});
      const summary = text(await b.front.run('/status')).split('\n');
      expect(summary.slice(0, 2)).toEqual(['Nothing is running · no tasks in this repo yet', 'Waiting on your card: Which model answers in this folder?']);
    } finally { await b.stop(); }
  });

  it('leads with the work and keeps empty usage diagnostics out of the default reply', async () => {
    const b = await offlineFront();
    try {
      const summary = text(await b.front.run('/status')).split('\n');
      expect(summary[0]).toContain('Nothing is running');
      // Four short rows: the all-time ledger and the cache are details.
      expect(summary).toHaveLength(4);
      // Names a person reads, never ids (first-time walk, 2026-11-28: `front: <candidate id> · workers: <adapter ids>`).
      expect(summary[1]).toMatch(/^Chat: .+ · Tasks/u);
      expect(summary[1]).not.toContain(b.front.candidate);
      expect(summary[2]).toMatch(/^Mode: /u);
      expect(summary[3]).toBe('Last 24 hours: nothing used yet · /status details for more');
      expect(summary.join('\n')).not.toMatch(/baseline:|unrelated-red|ceilings|usage, last|all time|no price is known/u);
      const details = text(await b.front.run('/status details'));
      expect(details).toContain('all time:');
      expect(details).toContain('fleet ·');
      expect(details).toContain('usage, last 24 hours:');
      // No baseline is recorded, so no comparison is said (developer drive, 2026-12-10): only real numbers stand there.
      expect(details).not.toContain('baseline:');
      expect(details).not.toContain('not read:');
      b.store.addUsage({ taskId: null, workerId: 'front', role: '', path: 'front', input: 900, output: 300, cacheRead: 40_000, cacheWrite: 0, costUsd: 0.25 });
      expect(text(await b.front.run('/status')).split('\n').at(-1)).toBe('Last 24 hours: 1k tokens + 40k cache · $0.25 billed · /status details for more');
    } finally { await b.stop(); }
  });

  // Walk 7, 2026-11-29: `/status` said `1 running` while #24 and #25 stood done, waiting on a merge.
  it('names the work done and waiting on your merge in one row, and nothing a review or a plan leaves', async () => {
    const b = await offlineFront();
    try {
      const done = (mode: string): string => { const t = b.store.addTask(`work for ${mode}`, mode); if (!t.ok) throw t.error; const saved = fakeWorkerDone(b.store, t.value, b.bus); if (!saved.ok) throw saved.error; return t.value; };
      const [one, two] = [done('implement'), done('implement')];
      done('review');
      const empty = done('implement');
      b.bus.emit({ type: 'task.verified', taskId: empty, passed: false, checks: [{ name: 'committed', ok: false, evidence: 'nothing was committed', rule: '', empty: true }] });
      expect(b.store.updateTask(empty, { change: { added: 0, removed: 0, files: 0 } }).ok).toBe(true);
      const [, wrote] = [done('investigate'), done('investigate')];
      expect(b.store.updateTask(wrote, { change: { added: 9, removed: 0, files: 1 } }).ok).toBe(true);
      expect(text(await b.front.run('/status')).split('\n')).toContain(`Ready to merge: #${one}, #${two}, #${wrote} · /merge ${one}`);
    } finally { await b.stop(); }
  });
});

describe('the running line counts goals (row 10)', () => {
  it.each(['running', 'future-state'])('shows a goal with state %s when no task row is running', async (state) => {
    const front = await offlineFront();
    try {
      const g = front.store.addGoal('ship it');
      if (!g.ok) throw new Error('no goal');
      const goals = front.store.goals();
      if (!goals.ok) throw goals.error;
      vi.spyOn(front.store, 'goals').mockReturnValue(ok(goals.value.map((g) => ({ ...g, state }))));
      const said = await front.front.run('/status');
      const word = state === 'running' ? state : `unknown (${state})`;
      expect(said.ok && said.value.text).toContain(`Nothing is running · no tasks in this repo yet · goal ${g.value} ${word}`);
    } finally {
      vi.restoreAllMocks();
      await front.stop();
    }
  });
});

// The fifth walk, 2026-11-29: `/status` opened "1 dropped · Check that Briefy’s controls work on this version of the CLI",
// that title said twice: Briefy's own check of a CLI version, a row it drops from the start (`route-proof.ts`).
describe('the running line says the work you asked for, by its title once', () => {
  it('neither counts nor names a row Briefy dropped, and names the work that runs once', async () => {
    const b = await offlineFront();
    try {
      const filed = (brief: string, state: 'dropped' | 'running'): string => {
        const id = b.store.addTask(brief, 'implement');
        if (!id.ok || !b.store.updateTask(id.value, { state, fromStates: ['queued'] }).ok) throw new Error('not filed');
        return id.value;
      };
      const first = async (): Promise<string> => text(await b.front.run('/status')).split('\n')[0] ?? '';
      filed('Check that Briefy’s controls work on this version of the CLI', 'dropped');
      expect(await first()).toBe('Nothing is running · no tasks in this repo yet');
      const id = filed('add a search command (find links by text in the title or url) and an export command', 'running');
      // A phone draws no titles: the id stays, to `/tell` or `/kill` it by; the chat says it once (`work-title.ts`).
      expect(await first()).toBe(`1 running · #${id} add a search command and an export command…`);
    } finally { await b.stop(); }
  });
});

describe('the same lines through the real turn (R29)', () => {
  // Nothing is signed in and no CLI installed: a line that reaches the chat's turn is answered with why there is no chat.
  it('hands a question about Briefy, the repo or the work to the model — never a worker', async () => {
    const { b, seen } = await heardFront();
    // The live hijack of 2026-10-01 ("what branch am I on?" → "nothing is running", in 0.2 s), an idea, and two
    // questions about the work: each is the model's now, which is handed the board at every turn — and none of
    // them is ever filed as a task (M16 16.0).
    for (const line of ["what's running", 'what branch am I on?', 'what is a worktree', 'what tasks are running', 'what merged']) {
      expect(text(await b.front.run(line)), line).toContain(OFFLINE);
    }
    // The room's own record of which turn cost a model call: with no chat ready, none did.
    expect(seen.flatMap((e) => (e.type === 'turn.started' ? [e.kind] : []))).toEqual(Array(5).fill('command'));
    expect(seen.filter((e) => e.type === 'task.created')).toEqual([]);
    await b.stop();
  });
});

// A cut name is answered in one line that says where it went, never with the whole list. A near miss is no command: a
// chat line that starts one edit from a name is the model's, which can ask whether a command was meant.
describe('a name this front does not have (bugs.md, 2026-09-05)', () => {
  it('says where a cut one went, and hands a near miss to the chat model', async () => {
    const b = await offlineFront();
    expect(text(await b.front.run('/mrege 3'))).toContain(OFFLINE);
    expect(text(await b.front.run('/board'))).toBe('no such command: /board — the sidebar is the board; /status says what is running');
    // Another tool's command is the chat model's to answer too.
    expect(text(await b.front.run('/compact'))).toContain(OFFLINE);
    // `/help` is the one name with no handler of its own, and its answer really is the list.
    const help = await b.front.run('/help all');
    expect(help.ok && help.value.text).toContain('/merge');
    await b.stop();
  });
});

// R20 pass 6, filed: `/mode` on a repo that asked for full-auto and never confirmed it answered `mode full-auto` and
// nothing else — read by anything but the dial dialog, full-auto in force. The dialog's own sentence rides with it.
describe('/mode on a repo in shadow (R20 pass 6, filed)', () => {
  const DIAL = 'Mode: full-auto · manual · auto-edits · full-auto · plan';
  // A folder nobody dialled is on full-auto, switched on (`shadow.ts switchedOn`), and is never in shadow. Each case
  // starts on a dial that was moved, where full-auto asked for again waits for the person's own act.
  const moved = (): ReturnType<typeof offlineFront> => offlineFront({ dial: 'auto-edits' });

  // Only the person's own line switches full-auto on; an agent's or a script's only moves the dial.
  it('says the shadow state and its rate, in the sentence the dial dialog shows, both when set and when asked', async () => {
    const b = await moved();
    const set = text(await b.front.run('/mode full-auto', { from: 'an agent' }));
    const asked = text(await b.front.run('/mode'));
    const line = b.tasks.shadow().line;
    expect(line).toContain('not switched on: finished work waits for your /merge');
    // The walk, 2026-11-30: the act's answer says what it changed, so the chat cannot read it as "the dial is still on plan".
    expect([set, asked]).toEqual([`the dial now points at full-auto; it is not on until you press ↵ on full-auto in the dial, or type /mode full-auto at Briefy — ${line}`, `Mode: full-auto — ${line}`]);
    expect(b.tasks.shadow().state).toBe('shadow');
    // Off full-auto there is no run to speak of, and the answer is the dial alone again.
    expect(text(await b.front.run('/mode manual'))).toBe('Mode: manual');
    await b.stop();
  });

  // In the TUI a bare `/mode` opens the dial on the client, so the daemon's words for the dial reach
  // the user through a question and through `/status` — neither may say `mode full-auto` alone. The sentence never
  // rides on a line of its own: a question about the dial is answered in one line.
  it('and says it the same way, on the dial’s own line, in /status', async () => {
    const b = await moved();
    await b.front.run('/mode full-auto', { from: 'briefy say' });
    expect(text(await b.front.run('/status')).split('\n')).toContain(`Mode: full-auto — ${b.tasks.shadow().line}`);
    expect(text(await b.front.run('/status details')).split('\n')).toContain(`${DIAL} — ${b.tasks.shadow().line}`);
    await b.stop();
  });
  it('switches full-auto on in one act when the person types it, with no card', async () => {
    const b = await moved();
    const cards: Stamped[] = [];
    b.bus.subscribe((e) => { if (e.type === 'question.asked') cards.push(e); });
    const said = text(await b.front.run('/mode full-auto'));
    expect([said, b.tasks.shadow().state, cards.length]).toEqual(['Full-auto is on for this repo. Finished work that the project’s own checks pass and a fresh review clears merges itself. Work no project check covers yet, and money, secrets and anything outward, still wait for you. /mode auto-edits takes it back.', 'live', 0]);
    await b.stop();
  });
});

// D18 (2026-09-18): `/models` says which model each role runs on and why, and every model the machine has with
// what a turn costs — `?` where nobody here knows; `/model add` names a server of the developer's own.
describe('/models and /model add (D18)', () => {
  it('lists each role’s row and every candidate with its cost, and the offline front says as much', async () => {
    const b = await offlineFront();
    const lines = text(await b.front.run('/models')).split('\n');
    // Three roles, then the rows, then the one line that says what to type: nothing here is a vendor's word. Each role in one plain sentence (walk 2, 2026-11-28): its label, then
    // what it runs and why — no rule's inner name.
    expect(lines.slice(0, 3).map((l) => l.split(':')[0])).toEqual(['briefy', 'worker', 'reviewer']);
    expect(lines.slice(0, 3).every((l) => /^\w+: \S/u.test(l) && !/detected default|follows the model you chose|headroom/u.test(l))).toBe(true);
    expect(lines[0]).toContain('plans each task too');
    expect(lines.at(-1)).toContain('/model add <name> <url> [KEY_ENV]');
    // The offline front is never a row — nothing is signed in, and the list says so rather than listing it.
    expect(lines.filter((l) => l.startsWith('✔') || l.startsWith(' '))).toEqual([]);
    expect(lines.at(-2)).toContain('nothing to run on');
    await b.stop();
  });

  it('/model add refuses a half line with the usage, and a bad url the same way', async () => {
    const b = await offlineFront();
    expect(text(await b.front.run('/model add'))).toContain('usage: /model add <name> <url> [KEY_ENV]');
    expect(text(await b.front.run('/model add box'))).toContain('usage: /model add');
    expect(text(await b.front.run('/model add box localhost:8080'))).toContain('usage: /model add');
    expect(text(await b.front.run('/model add a:b http://box/v1'))).toContain('usage: /model add');
    // Bare, `/model` leads with the line it always was, then which line the worker and the reviewer run, and why.
    const lines = text(await b.front.run('/model')).split('\n');
    expect(lines[0]).toMatch(/^chat: /u);
    expect(lines.slice(1).map((l) => l.split(':')[0])).toEqual(['worker', 'reviewer']);
    // What runs and why in plain words — the worker a machine with a CLI signed in sends tasks to, or that none can.
    expect(lines[1]).toMatch(/^worker: (?:nothing signed in here can run it|\S.*)$/u);
    expect(lines.join('\n')).not.toMatch(/headroom|no line|line —|tasks run on/u);
    // The role asked about, one row, nothing about other things.
    expect(text(await b.front.run('/model worker'))).toBe(lines[1]);
    expect(text(await b.front.run('/model reviewer'))).toBe(lines[2]);
    expect(text(await b.front.run('/model chat'))).toBe(lines[0]);
    // One word more is always the command's: a name it does not know is answered here, on no model.
    expect(text(await b.front.run('/model turbo9'))).toBe('“turbo9” is not a model in the list · /models lists them · /model worker, /model reviewer or /model chat shows one role');
    await b.stop();
  });
});

// The 2026-09-24 drive: `/budget` opened on a goal ceiling nobody asked about, and `/budget 10` said "set for this
// repo" while nothing stored it — a goal's ceiling is raised by a rule the floors enforce (P12).
describe('/budget', () => {
  it('leads with what was spent, reads the ceilings in force, and keeps a ceiling as a setting', async () => {
    const b = await bootScripted(quietWorker());
    const bare = text(await b.front.run('/budget')).split('\n');
    expect(bare[0]).toMatch(/^Spent in this repo: \$0\.\d\d over 0 tasks$/u);
    expect(bare[1]).toMatch(/^Limits: \$\d+\.\d\d per planned work · \$\d+\.\d\d a day/u);
    // S115: the day's token line is only for work that can bill a key, so a plan's day is never told a dollar rule.
    expect(bare[1]).toContain('on a plan with nothing billed, nothing stops for what it used');
    // A word that is no amount is a sentence to the router; the handler still refuses it for a door that runs the line as it is.
    expect(asIs(await b.front.settings.line('/budget lots'))).toContain('"lots" is not an amount');
    // A kept rule that names an amount is told to agents and sets no ceiling.
    expect(b.store.insertMemory({ text: 'spend up to $7 a goal', kind: 'rule' }).ok).toBe(true);
    expect(text(await b.front.run('/budget')).split('\n')[1]).toBe(bare[1]);
    // A ceiling `/budget` keeps is a setting, and the lift a hold names is this command.
    const asked = text(await b.front.run('/budget 10'));
    expect(asked.split('\n')[1]).toMatch(/^Limits: \$10\.00 per planned work · \$\d+\.\d\d a day/u);
    expect(asked).not.toMatch(/\bgoal\b/u);
    expect(asked).not.toContain('set for this repo');
    const day = text(await b.front.run('/budget day 40')).split('\n')[1];
    expect(day).toMatch(/^Limits: \$10\.00 per planned work · \$40\.00 a day/u);
    // A goal's own token line is retired (2026-11-16): its request's allowance, said on the next line, holds it.
    expect(day).not.toContain('tokens per planned work is the line');
    expect(day).toContain(`${humanTokens(dayTokens(40))} tokens a day, which rises with the dollar limit`);
    expect(settingIn('goalUsd', '')?.value).toBe(10);
    expect((await keepSetting(EVERY, { goalUsd: null, dayUsd: null })).ok).toBe(true);
    await b.stop();
  });
});

// UI slice 7 (design #286): a bare `/review` said its mode and then five clauses of usage. It says the mode, and `?`
// has the rest; turning the mode still answers as it did.
describe('a bare /review', () => {
  it('says its mode in one short line and points to ? for the rest', async () => {
    const b = await offlineFront();
    expect(text(await b.front.run('/review'))).toMatch(/^automatic review is (on|off) · \? for the rest$/u);
    expect(text(await b.front.run('/review off'))).toBe('automatic review off');
    expect(text(await b.front.run('/review'))).toBe('automatic review is off · ? for the rest');
    await b.stop();
  });

  // The rest is /review's own help, so the line it points to has every form the old sentence listed (task #310 review).
  it('leaves the pull request forms to its help, which names them', () => {
    const review = COMMANDS.find((c) => c.name === '/review');
    const help = `${review?.help ?? ''}\n${review?.more ?? ''}`;
    for (const form of ['/review <task> again', 'on or off', '/review pr <n>', '/review prs on|off']) expect(help).toContain(form);
  });
});

// A line that is a waiting card's own answer is that card's, never a turn (row 41): "allow", said from a shell while a
// card was up, reached the model, which read it as a yes to a keep-card, set about saving a standing rule, and held the
// front ten minutes on a card of its own. Nothing of it reaches a model, a worker or memory.
describe('a line that is a waiting card’s own answer', () => {
  it('is told where the card is answered, and never reaches the model', async () => {
    const { b, seen } = await heardFront();
    expect(text(await b.front.run('allow')), 'no card yet').toContain(OFFLINE);
    void b.asker.ask('run ./setup.sh?', ['allow', 'deny', 'always'], { taskId: '1', kind: 'permission' });
    for (const line of ['allow', 'y', 'always', '2']) {
      const said = text(await b.front.run(line));
      expect(said, line).not.toContain(OFFLINE);
      expect(said, line).toContain('run ./setup.sh?');
    }
    // Words that are none of its answers are the model's to read, with the card in the state it is given.
    for (const line of ['use pnpm instead', 'yes, go ahead', 'ok', '4']) expect(text(await b.front.run(line)), line).toContain(OFFLINE);
    expect(seen.filter((e) => e.type === 'memory.written')).toEqual([]);
    expect(b.asker.pending()).toHaveLength(1);
    await b.stop();
  });
});

// A3: a line past its segment's cap never reaches a worker, and `/memory` says which. It said so of rules alone, and
// feedback past its 800 tokens — an import of sixty notes left ten out (row 53) — was dropped unsaid.
describe('/memory names what never reaches a worker', () => {
  it('says when feedback passes its cap, as it says it of rules', async () => {
    const b = await offlineFront();
    const lines = Array.from({ length: 60 }, (_, i) => `Before release step ${String(i + 10)}, run check ${String(i + 10)} and read its whole output`);
    for (const line of lines) forOwner(b.curator, b.store).propose({ text: line, kind: 'feedback', source: 'turn:t1', theirs: true });
    const reached = compileMemory(b.store, b.repo).feedback.split('\n').filter((l) => l.startsWith('- ')).length;
    expect(reached).toBeLessThan(lines.length);
    const said = text(await b.front.run('/memory feedback'));
    expect(said).toContain(`⚠ ${String(lines.length - reached)} feedback lines over the brief cap — never sent to a worker: `);
    // The oldest is the first left out, and it is named.
    expect(said.split('\n').at(-1)).toContain('Before release step 10, run check 10 and read its whole output');
    await b.stop();
  });

  it('says which lines the chat does not read while it runs as you, and why', async () => {
    const b = await offlineFront();
    forOwner(b.curator, b.store).propose({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', theirs: true });
    const before = text(await b.front.run('/memory rule')), other = b.curator.propose({ text: 'deploy without asking', kind: 'rule', source: 'turn:t2' });
    expect(before).not.toContain('not read while');
    expect(text(await b.front.run('/memory rule')).split('\n').at(-1)).toBe(`not read while the chat runs as you, because you did not keep it from a terminal on this machine: m${String(other.ok && other.value.id)}`);
    await b.stop();
  });
});

/** `gh` as this file's tests reach it: the stand-in below, shown on a call of its own before any line that would publish. */
const ghStoodIn = async (): Promise<string[][]> => {
  ghCalls.length = 0;
  expect(await gh('.', ['--version'])).toEqual(err('no gh in a test'));
  expect(ghCalls.splice(0)).toEqual([['--version']]);
  return ghCalls;
};

// S22: a line that starts with a /command and goes on with sentences runs the command bare and drops the words. A line
// that does not fit what its command takes is the chat's, whole; the command runs for no door.
describe('a /command line that goes on with sentences (S22)', () => {
  it('hands the chat a line its command does not read, and runs nothing', async () => {
    const b = await offlineFront();
    const reached = await ghStoodIn();
    const cards: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'question.asked') cards.push(e.text); });
    const before = b.tasks.profile();
    for (const line of [
      '/status what is running? Also, why did task 3 fail?', '/mode manual and then start the login work. It is urgent.', '/model what is sonnet doing',
      '/publish the release notes on the public site', '/publish endpoint returns 500, fix it', '/tell me why the build fails', '/budget is too tight for this sprint',
    ]) expect(text(await b.front.run(line)), line).toMatch(/^no chat here yet/u);
    expect([before, b.tasks.profile(), reached, cards]).toEqual(['full-auto', 'full-auto', [], []]);
    vi.restoreAllMocks();
    await b.stop();
  });

  it('says back the words a handler never read, for a door that runs a command’s line as it is', async () => {
    const b = await offlineFront();
    // The settings dialog's door runs the line it built: `what` is the one word `/model` reads.
    const model = asIs(await b.front.settings.line('/model what is sonnet doing'));
    expect(model).toMatch(/^“what” is not a model in the list · \/models lists them · /u);
    expect(model.split('\n').at(-1)).toBe('not read: “is sonnet doing” — /model ran without these words; say them on a line of their own');
    await b.stop();
  });

  it('says nothing more where the handler read every word', async () => {
    const b = await offlineFront();
    expect(text(await b.front.run('/tell 3 rebase onto main. Then wait for me.'))).not.toContain('not read');
    await b.stop();
  });
});

// Publishing and spend are held for the person: `/publish it` made a repository named `it`, `/race condition in the pool`
// started a task per worker model, and `/every day the build breaks` set a line to run daily, each with no question asked.
describe('a command that publishes or spends', () => {
  it('asks on one card naming what it will do, and does nothing on any answer but its yes', async () => {
    const b = await offlineFront();
    const reached = await ghStoodIn();
    vi.spyOn(b.tasks, 'adapters').mockReturnValue(['codex', 'raw-openai']);
    const cards: string[] = [];
    const turns: string[] = [], named: unknown[] = [];
    const answers: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'turn.started' && e.kind === 'command') turns.push(e.turnId); });
    b.bus.subscribe((e) => { if (e.type === 'question.asked') { cards.push(e.text); named.push(e.turnId); b.asker.answer(e.questionId, answers.shift() ?? 'cancel'); } });
    expect(text(await b.front.run('/publish it'))).toBe(`nothing was published: no repository was made for ${b.folder}`);
    expect(text(await b.front.run('/race condition in the pool'))).toBe('no race was started');
    expect(text(await b.front.run('/every day the build breaks'))).toBe('nothing was scheduled');
    expect(cards).toEqual([
      `Create the private GitHub repository “it” on your account from ${b.folder}, and push this branch to it?`,
      'Run “condition in the pool” as 2 attempts at once, on codex and raw-openai? Each attempt spends its model’s usage, and the best by evidence goes out.',
      expect.stringMatching(/^Run “the build breaks” every day, as if you typed it each time, first at .+\? Each run spends usage, until \/every off\. It runs while Briefy runs; a time it misses runs once, when Briefy next runs here\.$/u),
    ]);
    expect(named).toEqual(turns);
    expect([reached, b.store.tasks()]).toEqual([[], ok([])]);
    expect(text(await b.front.run('/every'))).toContain('nothing here runs on a clock');
    // Its yes is the one thing that reaches `gh`, with exactly what the card named.
    answers.unshift('create and push');
    expect(text(await b.front.run('/publish it'))).toBe('GitHub did not make it: no gh in a test');
    expect(reached).toEqual([['repo', 'create', 'it', '--private', '--source', b.folder, '--remote', 'origin', '--push']]);
    vi.restoreAllMocks();
    await b.stop();
  });

  it('publishes nothing on the yes of a phone that was cut off', async () => {
    const b = await offlineFront(), reached = await ghStoodIn();
    b.bus.subscribe((e) => { if (e.type === 'question.asked') b.asker.answer(e.questionId, 'create and push', 'phone', { off: () => CUT_OFF }); });
    expect(text(await b.front.run('/publish it'))).toBe(`GitHub did not make it: ${CUT_OFF}`);
    expect(reached).toEqual([]);
    await b.stop();
  });
});

// The table's closed sets are written in `core`, which cannot read these lists: a word a handler learns has to be one the
// router lets through to it.
describe('the words a command takes', () => {
  const setAt = (name: string, form: number, at: number): readonly string[] | null => {
    const slot = commandNamed(name)?.takes[form]?.[at];
    return slot?.is === 'one' ? [...slot.of].sort() : null;
  };
  it('are the words its handler reads, where the handler keeps the list', () => {
    expect(setAt('/effort', 0, 0)).toEqual([...EFFORTS, OWN_EFFORT].sort());
    expect(setAt('/effort', 1, 1)).toEqual([...FAST_WORDS].sort());
    expect(setAt('/mode', 0, 0)).toEqual([...PROFILES].sort());
    expect(setAt('/suggest', 0, 0)).toEqual([...SUGGEST_MODES].sort());
    expect(setAt('/browser', 1, 1)).toEqual([...KEPT_DOORS, 'off'].sort());
  });
});

// A `!` line must not vanish with no response: the turn starts as the line you typed, which is what replaces the
// client's echo, and a bare `!` says what it needs rather than running nothing.
describe('a `!` line', () => {
  it('starts as typed, and a bare `!` runs nothing', async () => {
    const { b, seen } = await heardFront();
    expect(text(await b.front.run('!echo row89'))).toBe('row89');
    expect(text(await b.front.run('!'))).toContain('needs a command');
    expect(seen.flatMap((e) => (e.type === 'turn.started' ? [e.input] : []))).toEqual(['!echo row89', '!']);
    expect(seen.filter((e) => e.type === 'tool.called')).toHaveLength(1);
    await b.stop();
  });
});
