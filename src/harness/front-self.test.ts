// The filter that answers a line from Briefy's own state instead of asking a model (`front-self.ts`), held to a
// labelled corpus. A canned line that answers the wrong question costs more than a model turn — on 2026-10-01
// "what branch am I on?" came back "nothing is running" in 0.2 s — so the filter is selective: it answers only
// a line that can mean nothing else, and every other line reaches the model, which is handed the same state at
// every turn (`front-state.ts`). The bar is zero lines answered from state that were not about Briefy, and zero
// answered with the wrong command; what that costs is the recall the second test's title reads out.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { COMMANDS } from '../core/commands.js';
import { route } from '../core/router.js';
import { voiceOf } from '../core/voice-fixture.js';
import { openEvalFront } from '../evals/front-fixture.js';
import { parseJsonl } from '../evals/runner.js';
import { NO_AUTH } from '../evals/scripted.js';
import { tempRepo } from '../workers/fixture.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { finishedSaid, fleetText, selfCommand } from './front-self.js';

type About = '/model' | '/mode' | '/status';

/** About Briefy, said so that nothing in a repo could be meant: answered from state, by the command beside it. */
const CANNED: readonly (readonly [string, About])[] = [
  ['what model are you running on?', '/model'],
  ['what model are you on', '/model'],
  ['What model are you using?', '/model'],
  ['which model are you', '/model'],
  ['which model are you running right now', '/model'],
  ['what llm are you', '/model'],
  ['which llm are you using?', '/model'],
  ['what model is answering me', '/model'],
  ['which model is answering me', '/model'],
  ['what model am i talking to?', '/model'],
  ["what's your model?", '/model'],
  ['What’s your model?', '/model'],
  ['whats your model', '/model'],
  ['what is your current model', '/model'],
  ['which model do you use', '/model'],
  ['what model do you run on?', '/model'],
  ['what are you running on?', '/model'],
  ['what model is briefy using?', '/model'],
  ['hey briefy, what model are you on?', '/model'],
  ['ok, which model are you using now', '/model'],
  ['what model are you on, briefy?', '/model'],
  ['what mode are you in?', '/mode'],
  ['which mode are you in', '/mode'],
  ['what mode are you on right now', '/mode'],
  ['what mode are you set to', '/mode'],
  ["what's your mode", '/mode'],
  ['what is your current mode?', '/mode'],
  ['what are your permissions', '/mode'],
  ['what are your permissions set to?', '/mode'],
  ["what's your dial set to", '/mode'],
  ['are you in plan mode?', '/mode'],
  ['are you in full-auto?', '/mode'],
  ['are you in full auto mode', '/mode'],
  ['what mode is briefy in', '/mode'],
  ['how much have we spent', '/status'],
  ['how much have we spent?', '/status'],
  ['how much have we spent so far', '/status'],
  ['how much have you spent', '/status'],
  ['how much did we spend', '/status'],
  ['how much has briefy cost us', '/status'],
  ['how much have you cost me so far?', '/status'],
  ['how much are we spending', '/status'],
  ["what's our spend so far", '/status'],
  ['what have we spent', '/status'],
  ['how much money have we spent?', '/status'],
  ['how many tokens have we used', '/status'],
  ['how many tokens have you used so far', '/status'],
  ['status', '/status'],
  ['Status?', '/status'],
  ["what's running", '/status'],
  ['what is running', '/status'],
  ['whats running?', '/status'],
  ['anything running?', '/status'],
  ['is anything running', '/status'],
  ['is there anything running?', '/status'],
  ["what's going on?", '/status'],
  ['what is going on', '/status'],
  ['what are you doing?', '/status'],
  ['what are you working on', '/status'],
  ['what are you doing right now?', '/status'],
  ["what's your status", '/status'],
  ['are you busy?', '/status'],
  ['what is briefy doing', '/status'],
];

/** About Briefy too, but said so that a repo could be meant as well — "we" is the team as often as it is Briefy,
 *  "this" and "it" point at whatever was last on screen. The model answers these from its state; the command
 *  beside each is what the line is about, which is the recall the filter gives up, not a target. */
const TWO_WAYS: readonly (readonly [string, About])[] = [
  ['what mode are we in', '/mode'],
  ['what mode is it in', '/mode'],
  ['what are the permissions set to', '/mode'],
  ['what is the dial set to', '/mode'],
  ['what model are we on', '/model'],
  ['what are we running on', '/model'],
  ['which model is answering', '/model'],
  ['what model is this', '/model'],
  ['which model', '/model'],
  ['what has this cost', '/status'],
  ['how much did that cost', '/status'],
  ['how much has this session cost', '/status'],
  ['how much have I spent', '/status'],
  ['how much have we spent today', '/status'],
  ['what tasks are running', '/status'],
  ['is a task running', '/status'],
  ['what are you running', '/status'],
  ['are you running?', '/status'],
  ["what's happening", '/status'],
  ['how is the task going', '/status'],
  ["how's the work going", '/status'],
  ['how are the tasks doing', '/status'],
];

/** Not a question the canned lines answer. The stress test's live hijacks first, then the ordinary questions it
 *  found taken offline, each topic word in the sense a repo gives it, Briefy asked about something in the repo,
 *  the work on the board (the model is handed the board), the idea of a thing, and two asks in one line. */
const ELSEWHERE: readonly string[] = [
  'what branch am I on?', // e65-model-02, live hijack 2026-10-01
  'what mode does vim start in?', // e65-model-03
  'where is the merge function defined', // e65-model-04
  "what's the model field in package.json?", // e65-model-05
  'which branch has the fix',
  'which branch are we on',
  'what commit are we on',
  "what's the status of my branch",
  'status of the build',
  'what is the status of the migration',
  "what's the status code for not found",
  'which status code does the login endpoint return',
  'what is the status field in the task table',
  'status code 404',
  'status: fix the flaky test',
  'what mode is the editor in',
  'what mode should the app run in for production',
  'what is strict mode',
  'is the app in debug mode?',
  'what mode do you recommend for the linter',
  'what mode are you using for the build',
  'what method sets the mode',
  'what permissions does the deploy script need',
  'what permissions do you need to write the cache dir',
  'what are the permissions on deploy.sh',
  'what model does the classifier use',
  'which model should I use for embeddings',
  'what model would you recommend for summarization',
  'what model would you use for this',
  'which model is best for code review',
  'which model are you editing?',
  'what is the data model for orders',
  'what model are we using for embeddings',
  'what model are you using for the tests',
  'which model is answering the support tickets',
  'what does the model field do',
  'how do I change the model in config.json',
  "what's the default model in settings.ts",
  'what variable holds the model name',
  'which module exports the model loader',
  'how much does this function cost to run',
  'what is the cost of this query',
  'how much would it cost to host this',
  'how much have we spent on hosting this month',
  'how much have you spent on the refactor',
  'what is the budget field in the config',
  'what class handles the cost calculation',
  'how much did the build cost',
  "what's our bill",
  'what is our cost so far',
  'how much memory is the server using',
  'what is running on port 3000',
  'which port is the server running on',
  'is the build running',
  'what tests are running in CI',
  'are the tests running?',
  'is the dev server running',
  'what processes are running',
  "what's running on this machine",
  'what is running the cron job',
  'is anything running locally',
  'is there anything running locally or in any of the branch under it',
  'what is going on in this file',
  "what's going on with the merge function",
  'what is happening in src/app.ts',
  'what are you doing with the auth module?',
  'what are you doing to the database',
  'what are you running the tests with',
  'what branch are you on?',
  'what commit are you on',
  'how are you doing?',
  'who are you',
  'what can you do',
  'what does /status show',
  'what does this function do',
  'where is the auth check in src/auth.ts?', // e65-model-01
  'why did the build fail',
  'which job failed in CI',
  'what changes are in this commit',
  'how many tasks does the scheduler queue',
  'which endpoint returns the status',
  'what merged', // e65-model-06
  'which branches are waiting',
  'why is #1 parked', // e65-model-07
  'where are the changes',
  'did anything land',
  'are any tasks blocked',
  'what is merged',
  'did a task fail',
  'what are the tasks',
  'how many tasks are queued',
  'which worktrees are there',
  'is there a task for the readme',
  'what is #3',
  'what happened to #12',
  'are the changes done which you were saying',
  'what is a worktree',
  "what's a worktree",
  'what is a git worktree',
  'what are worktrees',
  'what is a branch',
  'what is a merge commit',
  'what is a task',
  'what is the difference between a branch and a worktree',
  'what does merged mean',
  'what is git status',
  'what does git status do',
  'how many branches can git have',
  'why do people use worktrees',
  'which is better, a branch or a worktree',
  'what merged and what is still waiting',
  'what model are you on?\nalso fix the failing test',
  'status and then merge #2',
];

const ABOUT = [...CANNED, ...TWO_WAYS];
const answered = ABOUT.filter(([line, about]) => selfCommand(line) === about).length;
const PERCENT = 100;

// F-e78 file ledger: e78/run.ts (§27 P8, task row 81; ambiguity regression 2026-10-01).
// e78-state-1..8, in order below, keep their exact inputs and v.ok && lines===1 predicate in
// "E78 answers every state question in one line and holds its E1 own-word subset to 95%".
// Every E1 id/input/label survives in sets/e1.jsonl (mined routing corpus, not generated replies).
// The 17 ids below keep the exact ownWords predicate and v.ok aggregate >=0.95 in that same case;
// all other E1 rows remain excluded model chat. No tone or provider assertion is introduced.
// Only the duplicate e78/run.ts loop and MORE/npm registrations may retire; E1's corpus stays.
// core/voice.test.ts keeps each independent judge and both budget boundaries.
const STATE = [
  'what model are you running on?', 'which model is answering me',
  'how much have we spent', 'how much have you cost us so far',
  'what mode are you in', 'what are your permissions set to',
  'what are you working on', "what's running",
];
// Walk 8 (2026-12-09): seven plain-speech rows the router kept raw as memory (e1-013, 086, 147, 155, 157, 182, 203)
// are no longer the router's to keep: the model reads them, or the front's re-read holds the one that compiles.
// The five mashed-keyboard rows (e1-261 to 265) are the model's too: no letter test answers them first.
const OWN_IDS = ['e1-080', 'e1-084', 'e1-111', 'e1-116', 'e1-225'];

it('E78 answers every state question in one line and holds its E1 own-word subset to 95%', async () => {
  const corpus = await parseJsonl('src/evals/sets/e1.jsonl', z.object({ id: z.string(), input: z.string(), label: z.string() }));
  const own = corpus.filter((c) => route(c.input).kind !== 'chat' || selfCommand(c.input) !== null);
  expect(own.map((c) => c.id)).toEqual(OWN_IDS);
  const b = await openEvalFront(await tempRepo(), { ...NO_AUTH, codexLogin: false });
  try {
    for (const [i, input] of STATE.entries()) {
      const r = await b.front.run(input);
      expect(voiceOf(input, r.ok ? r.value.text : ''), `e78-state-${String(i + 1)}: ${input}`)
        .toMatchObject({ ok: true, lines: 1, leads: true, filler: null });
    }
    const samples = [];
    for (const c of own) {
      const r = await b.front.run(c.input);
      samples.push({ ...c, ...voiceOf(c.input, r.ok ? r.value.text : '') });
    }
    const failed = samples.filter((s) => !s.ok);
    expect((samples.length - failed.length) / samples.length, JSON.stringify(failed)).toBeGreaterThanOrEqual(0.95);
  } finally {
    await b.stop();
  }
});

describe('a line answered from Briefy’s own state, and every other line left to the model (2026-10-01)', () => {
  // F-e65 ledger: run.ts NOT_STATE and sets/e65.jsonl, M16 16.0 / 2026-10-01.
  // The seven labelled ELSEWHERE inputs above already assert selfCommand === null in this case:
  // every non-null command is reported as wrong. Keep them here; retire only their duplicate eval loop.
  it(`answers nothing from state that is not about Briefy, and nothing with the wrong command, over ${String(ABOUT.length + ELSEWHERE.length)} lines`, () => {
    const lines = [...ABOUT, ...ELSEWHERE.map((line) => [line, null] as const)];
    const wrong = lines.flatMap(([line, about]) => {
      const said = selfCommand(line);
      return said === null || said === about ? [] : [`${line} → ${said}`];
    });
    expect(wrong).toEqual([]);
  });

  it(`answers ${String(answered)} of the ${String(ABOUT.length)} lines about Briefy itself — recall ${String(Math.round((answered / ABOUT.length) * PERCENT))}% — every one said the canned way`, () => {
    expect(CANNED.filter(([line, about]) => selfCommand(line) !== about).map(([line]) => line)).toEqual([]);
  });

  it('leaves a line about Briefy that a repo could also mean to the model, which holds the same state', () => {
    expect(TWO_WAYS.filter(([line]) => selfCommand(line) !== null).map(([line]) => line)).toEqual([]);
  });

  // Every target the filter can name has to be a command that still exists, or a question routes to a handler
  // that is not there. Counted against the registry rather than listed, so the day a target is cut it says so.
  it('names only commands the registry still has', () => {
    for (const target of new Set(CANNED.map(([line]) => selfCommand(line)))) expect(COMMANDS.some((c) => c.name === target), target ?? '').toBe(true);
  });
});

// First-time walk, 2026-11-28: `/status` said "12 finished" for three things asked — every review, plan and fix row
// counted as one. What was asked counts once: a task of its own, or one piece of planned work.
describe('what has finished, counted as it was asked', () => {
  it('counts a lone task and a piece of planned work once each, and says the steps beside them', () => {
    const rows = [{ goalId: null, mode: 'implement' }, { goalId: null, mode: 'review' }, ...['investigate', 'implement', 'implement', 'review'].map((mode) => ({ goalId: 'g1', mode }))];
    expect(finishedSaid(rows)).toBe('2 finished (6 tasks, counting their reviews and plans)');
    expect(finishedSaid([{ goalId: null, mode: 'implement' }])).toBe('1 finished');
  });
});

// Developer drive, 2026-12-10: `/status details` said "fleet · 0/1 running" right over "limits · 6 workers at once",
// and nothing on screen, in the log or in the chat's state said why. The plan's pace had pressed it; the reason was read
// for queued rows and dropped everywhere else.
describe('a fleet pressed below its limit', () => {
  const fleet = (slowed: string) => () => ({ wip: { taken: 0, waiting: 0, limit: 1 }, view: { limits: DEFAULT_LIMITS, asked: 6, holds: 8, note: '', rules: {} }, quota: '', slowed });
  it('says what presses it, beside the number', () => {
    expect(fleetText({ fleet: fleet('plan 96% used') }).split('\n')[0]).toBe('fleet · 0/1 running · 0 queued · slowed: plan 96% used');
    expect(fleetText({ fleet: fleet('') }).split('\n')[0]).toBe('fleet · 0/1 running · 0 queued');
  });
});
