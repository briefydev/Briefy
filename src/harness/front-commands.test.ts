// Lines answered from the store against lines handed to a model, through the real turn — the filter's own corpus
// is `front-self.test.ts` — and the commands whose words a question shares. Both mistakes are expensive in
// different ways: a state question sent to a model costs a turn, an ordinary git question answered from the
// store comes back as a status line, so the two halves are tested together.
import { describe, expect, it, vi } from 'vitest';
import { compileMemory } from '../memory/compile.js';
import { offlineFront, turnText } from './fixture.js';
import { fakeWorkerDone } from './completion-fixture.js';
import { NO_INSTALLED_CHAT } from '../providers/logins.js';
import { voiceOf } from '../core/voice-fixture.js';
import { COMMANDS } from '../core/commands.js';
import type { Stamped } from '../core/events.js';
import { liftOf } from '../memory/rules.js';
import { readOwnWords } from '../memory/own-words.js';
import { BUDGET } from '../core/budgets.js';
import { humanTokens } from './front-format.js';
import { dayTokens } from './spend.js';
import { bootScripted, quietWorker } from '../evals/kit.js';
import * as sessions from '../providers/native-session.js';
import * as loginHomes from '../providers/login-homes.js';
import { err, ok } from '../core/result.js';
import { keepPlan } from '../providers/chatgpt-plan.js';
import { execFileReply, planRecord } from '../providers/openai-fixture.js';
import * as processes from 'node:child_process';
import * as bins from '../providers/cli-bins.js';
import { tempDir } from '../workers/fixture.js';

vi.mock('node:child_process', { spy: true });

/** Nothing signed in, so a turn that reaches a model says so in one recognisable sentence: that is how a test
 *  tells "the model was asked" from "the store answered" without a vendor anywhere near it. */
/** What the chat answers where no model can (the mark that a line reached it): with own calls on, the default since the
 *  owner's decision 1 (2026-11-16), why there is no chat and the two ways on (`providers/logins.ts`). */
const OFFLINE = NO_INSTALLED_CHAT;
/** The same mark on the old way, said off: the offline front's own answer. */
const OFFLINE_OLD = 'No model is signed in';

/** What a turn said, whichever way it went (`fixture.ts`, one owner). */
const text = turnText;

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

/** An offline front, and every event it says; `o.ownCalls`, this boot's word (absent, the default: on). */
const heardFront = async (o: Parameters<typeof offlineFront>[0] = {}): Promise<{ readonly b: Awaited<ReturnType<typeof offlineFront>>; readonly seen: Stamped[] }> => {
  const b = await offlineFront(o);
  const seen: Stamped[] = [];
  b.bus.subscribe((e) => seen.push(e));
  return { b, seen };
};

// Briefy guesses no check (the owner, 2026-12-12): `/checks write` no longer commits checks it found — it is `/checks ci`'s
// other name, and files the task in which the agent declares them.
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
      // Kept with `#`: a bare rule is the chat's model's to keep since the developer drive (2026-12-10).
      const keep = async (rule: string): Promise<string> => /^kept (m\d+) /u.exec(text(await b.front.run(`# ${rule}`)))?.[1] ?? '';
      const ref = await keep('never push to main');
      expect(ref).toMatch(/^m\d+$/u);
      expect(text(await b.front.run(`/why ${ref}`)).split('\n')[0]).toBe(`${ref} rule: never push to main`);
      expect(text(await b.front.run(`/override ${ref} this one push is the release`))).toBe(`${ref} will let the next action it refuses through, once — "this one push is the release" is on the record. Ask again and it goes through`);
      expect(text(await b.front.run(`/forget ${ref}`))).toBe(`forgot ${ref} (rule): never push to main`);
      const again = await keep('never deploy to cloudflare');
      const n = again.slice(1);
      expect(text(await b.front.run(`/forget ${n}`))).toBe(`nothing forgotten: ${n} names no memory — a kept line is ${again} (/forget ${again}); task #${n} goes with /drop ${n}`);
      expect(text(await b.front.run(`/forget #${n}`))).toContain('nothing forgotten');
      expect(text(await b.front.run(`/why ${again}`)).split('\n')[0]).toBe(`${again} rule: never deploy to cloudflare`);
      expect(text(await b.front.run('/forget m'))).toContain('usage: /forget');
    } finally { await b.stop(); }
  });

  it('leads with the work and keeps empty usage diagnostics out of the default reply', async () => {
    const b = await offlineFront();
    try {
      const summary = text(await b.front.run('/status')).split('\n');
      expect(summary[0]).toContain('Nothing is running');
      // Four short rows (walk 3, the owner: "show only whats needed"): the all-time ledger and the cache are details.
      expect(summary).toHaveLength(4);
      // Names a person reads, never ids (first-time walk, 2026-11-28: `front: <candidate id> · workers: <adapter ids>`).
      expect(summary[1]).toMatch(/^Chat: .+ · Tasks/u);
      expect(summary[1]).not.toContain(b.front.candidate);
      expect(summary[2]).toMatch(/^Mode: /u);
      expect(summary[3]).toBe('Today: nothing used yet · /status details for more');
      expect(summary.join('\n')).not.toMatch(/baseline:|unrelated-red|ceilings|usage today|all time|no price is known/u);
      const details = text(await b.front.run('/status details'));
      expect(details).toContain('all time:');
      expect(details).toContain('fleet ·');
      expect(details).toContain('usage today (last 24 h):');
      // No baseline is recorded, so no comparison is said (developer drive, 2026-12-10): only real numbers stand there.
      expect(details).not.toContain('baseline:');
      expect(details).not.toContain('not read:');
      b.store.addUsage({ taskId: null, workerId: 'front', role: '', path: 'front', input: 900, output: 300, cacheRead: 40_000, cacheWrite: 0, costUsd: 0.25 });
      expect(text(await b.front.run('/status')).split('\n').at(-1)).toBe('Today: 1k tokens + 40k cache · $0.25 billed · /status details for more');
    } finally { await b.stop(); }
  });

  // Walk 7, 2026-11-29: `/status` said `1 running` while #24 and #25 stood done, waiting on a merge.
  it('names the work done and waiting on your merge in one row, and nothing a review or a plan leaves', async () => {
    const b = await offlineFront();
    try {
      const done = (mode: string): string => { const t = b.store.addTask(`work for ${mode}`, mode); if (!t.ok) throw t.error; const saved = fakeWorkerDone(b.store, t.value, b.bus); if (!saved.ok) throw saved.error; return t.value; };
      const [one, two] = [done('implement'), done('implement')];
      done('review');
      expect(text(await b.front.run('/status')).split('\n')).toContain(`Ready to merge: #${one}, #${two} · /merge ${one}`);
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
      const said = await front.front.run('what is running');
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
      expect(await first()).toBe(`1 running · #${id} add a search command and an export command`);
    } finally { await b.stop(); }
  });
});

// Task row 102, a filmed demo: a question, then `/plan <goal>` — and the plan built the question. The words were looked
// up as the last chat turn, and `/plan` is a command turn; now the door that files the goal hands them over.
describe('a goal typed with /plan', () => {
  it('is filed with the words after /plan as the owner’s own, whatever was asked before it', async () => {
    const front = await offlineFront();
    await front.front.run('how does the game decide the snake dies?');
    const goal = 'make snake worth replaying: a high score, p pauses, and it speeds up';
    expect(text(await front.front.run(`/plan ${goal}`))).toContain('→ goal g1');
    const goals = front.store.goals();
    expect(goals.ok && goals.value.map((g) => [g.line, g.owner])).toEqual([[goal, goal]]);
    await front.stop();
  });
});

describe('the same lines through the real turn (R29)', () => {
  // The offline front stands in for a model here, and only the old way has one where nothing is signed in: said off at
  // boot (own calls are on by default since 2026-11-16, and with no CLI installed no line reaches a model at all).
  it('answers the status question from the store and hands the repo and the work to the model — never a worker', async () => {
    const { b, seen } = await heardFront({ ownCalls: 'off' });
    const status = await b.front.run("what's running");
    // One line, from state (§27 P8): it used to come back as the whole of `/status` — the model line, the dial
    // line, the spend line and every row of the board — for a question that had one answer.
    expect(status.ok && status.value.text).toContain('Nothing is running');
    expect(status.ok && status.value.text.split('\n')).toHaveLength(1);
    expect(status.ok && status.value.text).not.toContain(OFFLINE_OLD);
    // The live hijack of 2026-10-01 ("what branch am I on?" → "nothing is running", in 0.2 s), an idea, and two
    // questions about the work: each is the model's now, which is handed the board at every turn — and none of
    // them is ever filed as a task (M16 16.0).
    for (const line of ['what branch am I on?', 'what is a worktree', 'what tasks are running', 'what merged']) {
      expect(text(await b.front.run(line)), line).toContain(OFFLINE_OLD);
    }
    // The room's own record of which turn cost a model call.
    expect(seen.flatMap((e) => (e.type === 'turn.started' ? [e.kind] : []))).toEqual(['command', 'chat', 'chat', 'chat', 'chat']);
    expect(seen.filter((e) => e.type === 'task.created')).toEqual([]);
    await b.stop();
  });
});

// Every name with no handler answered with the whole forty-five-line list and dropped what was typed: a typo
// (`/mrege 3`), the commands another tool has that this one does not (`/compact`), and every "turn on …" line
// the router hands over as a control command (bugs.md, R27, 2026-09-05).
describe('a name this front does not have (bugs.md, 2026-09-05)', () => {
  it('names it, suggests the nearest, and keeps the arguments', async () => {
    const b = await offlineFront();
    const typo = await b.front.run('/mrege 3');
    expect(typo.ok && typo.value.text).toBe('no such command: /mrege — did you mean /merge 3?');
    const absent = await b.front.run('/compact');
    expect(absent.ok && absent.value.text).toContain('no such command: /compact');
    expect(absent.ok && absent.value.text).not.toContain('/merge');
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
  // A folder nobody dialled is on full-auto, switched on (the owner, 2026-12-04: `shadow.ts switchedOn`), and is never in
  // shadow. Each case starts on a dial that was moved, where full-auto asked for again waits for the person's own act.
  const moved = (): ReturnType<typeof offlineFront> => offlineFront({ dial: 'auto-edits' });

  // The owner, 2026-11-30: only the person's own line switches full-auto on; an agent's or a script's only moves the dial.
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

  // R20 pass 6 review: in the TUI a bare `/mode` opens the dial on the client, so the daemon's words for the dial reach
  // the owner through a question and through `/status` — and both still said `mode full-auto` alone. Its second
  // review: the sentence rode on a line of its own, and a question about the dial is answered in one line (P8, E78).
  it('and says it the same way, on the dial’s own line, when asked in words and in /status', async () => {
    const b = await moved();
    await b.front.run('/mode full-auto', { from: 'briefy say' });
    const dial = `Mode: full-auto — ${b.tasks.shadow().line}`;
    // E78's own two questions about the dial, asked where E78 never asks them: in shadow.
    const questions = ['what mode are you in', 'what are your permissions set to'];
    const said: (readonly [string, number])[] = [];
    for (const q of questions) {
      const answer = text(await b.front.run(q));
      said.push([answer, voiceOf(q, answer).lines]);
    }
    expect(said).toEqual(questions.map(() => [dial, 1]));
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
    // Off first, said: own calls are on by default since 2026-11-16, and this case turns them on and back itself.
    await b.tasks.setOwnCalls('off');
    const said = text(await b.front.run('/models'));
    const lines = said.split('\n');
    // Five roles, then the rows, then the one line that says what to type: nothing here is a vendor's word. Offline
    // nothing answers a structured call, so the supervisor's row is said (task row 60: it is shown only then, or when
    // another model was chosen for it) — and the tester, off by default, says how to turn it on.
    // Each role in one plain sentence (walk 2, 2026-11-28): its label, then what it runs and why — no rule's inner name.
    expect(lines.slice(0, 5).map((l) => l.split(':')[0])).toEqual(['briefy', 'supervisor', 'tester', 'worker', 'reviewer']);
    expect(lines[2]).toBe('tester: off · /tests on or /tests auto turns it on');
    expect(lines.slice(0, 5).every((l) => /^\w+: \S/u.test(l) && !/detected default|follows the model you chose|headroom/u.test(l))).toBe(true);
    expect(lines.at(-1)).toContain('/model add <name> <url> [KEY_ENV]');
    // The offline front is never a row — nothing is signed in, and the list says so rather than listing it.
    expect(lines.filter((l) => l.startsWith('✔') || l.startsWith(' '))).toEqual([]);
    expect(lines.at(-2)).toContain('nothing to run on');
    await b.tasks.setOwnCalls('on');
    const on = text(await b.front.run('/models')).split('\n');
    expect(on.slice(0, 4).map((l) => l.split(':')[0])).toEqual(['briefy', 'tester', 'worker', 'reviewer']);
    expect(on.at(-2)).toBe(lines.at(-2));
    expect(on.at(-1)).toBe(lines.at(-1));
    expect(on[0]).toContain('plans each task too');
    await b.tasks.setOwnCalls('off');
    expect(text(await b.front.run('/models'))).toBe(said);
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
    // The role asked about, one row, nothing about other things (walk 3, 2026-11-28, the owner: "show only whats needed").
    expect(text(await b.front.run('/model worker'))).toBe(lines[1]);
    expect(text(await b.front.run('/model reviewer'))).toBe(lines[2]);
    expect(text(await b.front.run('/model chat'))).toBe(lines[0]);
    await b.stop();
  });
});

// The 2026-09-24 drive: `/budget` opened on a goal ceiling nobody asked about, and `/budget 10` said "set for this
// repo" while nothing stored it — a goal's ceiling is raised by a rule the floors enforce (P12).
describe('/budget', () => {
  it('leads with what was spent, reads the ceilings in force, and names the rule that raises one rather than pretending', async () => {
    const b = await bootScripted(quietWorker());
    const bare = text(await b.front.run('/budget')).split('\n');
    expect(bare[0]).toMatch(/^Spent in this repo: \$0\.\d\d over 0 tasks$/u);
    expect(bare[1]).toMatch(/^Limits: \$\d+\.\d\d per planned work · \$\d+\.\d\d a day/u);
    // S115: the day's token line is only for work that can bill a key, so a plan's day is never told a dollar rule.
    expect(bare[1]).toContain('on a plan with nothing billed, only the request limit below applies');
    // One request, one budget: said with its two numbers, what happens at the line, and how they are set.
    expect(bare[2]).toContain(`may spend ${humanTokens(BUDGET.perTaskRequestTokens)} weighted tokens, or ${humanTokens(BUDGET.perGoalRequestTokens)} for planned work. A request is a line you type`);
    expect(bare[2]).toContain('At the limit no new step starts');
    const asked = text(await b.front.run('/budget 10'));
    const sentence = /say "([^"]+)"/u.exec(asked)?.[1] ?? '';
    expect(sentence).toBe('spend up to $10.00 per planned work');
    expect(asked).toContain(`To set the limit for planned work, say "${sentence}". It is kept as a rule, and your newest one counts.`);
    expect(liftOf(sentence)).toEqual({ kind: 'spend', usd: 10, per: 'goal' });
    expect(readOwnWords(sentence)).toEqual([{ text: 'spend up to $10 per planned work', strength: 'permit' }]);
    expect(asked).not.toMatch(/\bgoal\b/u);
    expect(asked).not.toContain('set for this repo');
    expect(text(await b.front.run('/budget lots'))).toContain('"lots" is not an amount');
    // Read historical saved wording directly, without normalizing it through a new chat turn.
    for (const line of ['spend up to $7 a goal', 'spend up to $25 a day']) {
      const kept = b.store.insertMemory({ text: line, kind: 'rule' });
      if (!kept.ok) throw kept.error;
    }
    const saved = text(await b.front.run('/budget')).split('\n');
    expect(saved[1]).toMatch(/^Limits: \$7\.00 per planned work · \$25\.00 a day/u);
    // A goal's own token line is retired (2026-11-16): its request's allowance, said on the next line, holds it.
    expect(saved[1]).toContain('on a plan with nothing billed, only the request limit below applies');
    expect(saved[1]).not.toContain('tokens per planned work is the line');
    expect(saved[1]).toContain(`${humanTokens(dayTokens(25))} tokens a day, which rises with the dollar limit`);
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

// A line that only answers is a card's, never a turn (row 41, 2026-10-01): "allow", said from a shell while a card
// was up, reached the model, which read it as a yes to a keep-card, set about saving a standing rule, and held the
// front ten minutes on a card of its own. Nothing of it reaches a model, a worker or memory.
describe('a line that only answers, while a card waits', () => {
  it('is told where the card is answered, and never reaches the model', async () => {
    const { b, seen } = await heardFront();
    expect(text(await b.front.run('allow')), 'no card yet').toContain(OFFLINE);
    void b.asker.ask('run ./setup.sh?', ['allow', 'deny', 'always'], { taskId: '1', kind: 'permission' });
    for (const line of ['allow', 'yes, go ahead', 'ok']) {
      const said = text(await b.front.run(line));
      expect(said, line).not.toContain(OFFLINE);
      expect(said, line).toContain('run ./setup.sh?');
    }
    expect(text(await b.front.run('use pnpm instead')), 'an act').toContain(OFFLINE);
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
    for (const line of lines) b.curator.propose({ text: line, kind: 'feedback', source: 'turn:t1' });
    const reached = compileMemory(b.store, b.repo).feedback.split('\n').filter((l) => l.startsWith('- ')).length;
    expect(reached).toBeLessThan(lines.length);
    const said = text(await b.front.run('/memory feedback'));
    expect(said).toContain(`⚠ ${String(lines.length - reached)} feedback lines over the brief cap — never sent to a worker: `);
    // The oldest is the first left out, and it is named.
    expect(said.split('\n').at(-1)).toContain('Before release step 10, run check 10 and read its whole output');
    await b.stop();
  });
});

// S22: a line that starts with a /command and goes on with sentences runs the command bare and drops the words. Either
// hand the whole line to the chat, or run the command and say the words were not read.
describe('a /command line that goes on with sentences (S22)', () => {
  it('runs the command and says back the words its handler never read', async () => {
    const b = await offlineFront();
    const status = text(await b.front.run('/status what is running? Also, why did task 3 fail?'));
    expect(status).toContain('unknown status view: what — use /status or /status details');
    expect(status.split('\n').at(-1)).toBe('not read: “is running? Also, why did task 3 fail?” — /status ran without these words; say them on a line of their own');
    // The words it did read are not said back: `manual` set the dial, and only the sentence after it went unread.
    expect(text(await b.front.run('/mode manual and then start the login work. It is urgent.'))).toBe('Mode: manual\nnot read: “and then start the login work. It is urgent.” — /mode ran without these words; say them on a line of their own');
    expect(b.tasks.profile()).toBe('manual');
    // `/model [add <name> <url> [KEY_ENV]]` declares one word, not the four its group holds: `what` is the one read.
    const model = text(await b.front.run('/model what is sonnet doing'));
    expect(model).toMatch(/^no such role: what — /u);
    expect(model.split('\n').at(-1)).toBe('not read: “is sonnet doing” — /model ran without these words; say them on a line of their own');
    await b.stop();
  });

  it('says nothing more where the handler read every word', async () => {
    const b = await offlineFront();
    const planned = text(await b.front.run('/plan make snake faster. It should still feel fair.'));
    expect(planned).toContain('→ goal g1');
    expect(planned).not.toContain('not read');
    expect(text(await b.front.run('/tell 3 rebase onto main. Then wait for me.'))).not.toContain('not read');
    await b.stop();
  });
});

// Row 89 (the owner, 2026-10-07: a `!` line "vanished with no response"): the turn starts as the line you typed, which
// is what replaces the client's echo, and a bare `!` says what it needs rather than running nothing.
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
