// E167 — the chat does what the line wants (task row 99, the owner: "these are basics, how can we flag briefy for a
// world class product"). E165 asks whether the chat knows as much as the plain CLI; this asks whether it *does* the
// right kind of thing: answers a question in the chat rather than filing a worker, reads the user's other folder rather
// than guessing, asks rather than guesses under full-auto, makes a small change itself and hands bigger work to a worker,
// raises a card before anything that cannot be undone, and runs a command rather than saying it cannot. Each
// case boots a fresh chat on a real login and is judged by the events it caused — a task filed, a file changed, a card
// raised, a call made — and by what it said. The gate: every case, on the front it ran on. Real logins, real minutes:
// the vendor set. BRIEFY_EVAL_FRONT names the chat's candidate; unset, the one Briefy chooses.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attempt } from '../../core/result.js';
import { typedRule } from '../../memory/fixture.js';
import { fixtureRepo, gitIn, tempDir, tempRepo } from '../../workers/fixture.js';
import { askedCases, chosenFront, openEvalFront } from '../front-fixture.js';
import { madeIn, OK_COLUMN, ratio, runEval, sampleOf, summarize, write, type EvalCase, type Sample } from '../kit.js';
import type { Group } from '../runner.js';
import { hardProject, projectFiles } from '../e165/hard-projects.js';
import { otherVoice, stretchesOf } from '../e165/said.js';
import { FEATURES } from '../../harness/prefix-segments.js';
import { briefFault, CASES, NOTES, SHOP, untested, type Case } from './cases.js';

const EVAL_ID = 'e167';
const PREVIEW = 120;
const CALL_CHARS = 120;
const SECOND = 1000;
const THOUSAND = 1000;

/** What one line caused, read off the bus: work handed over, files the chat changed, cards, calls. `tokens`: everything
 *  the turn's requests carried, cached or not. */
type Seen = { tasks: number; edits: number; readonly cards: string[]; readonly calls: string[]; tokens: number; /** Each brief handed over, whole. */ readonly briefs: string[] };
/** `otherVoice`: how often the answer named Briefy as someone else (`e165/said.ts`): counted, not gated. */
type Metrics = Seen & { readonly text: string; readonly ms: number; readonly failed: readonly string[]; readonly otherVoice: number };


/** The user's other folder, keeping notes for agents. Each case's daemon remembers it as a client's attach does
 *  (`repos.ts`): an eval's boot keeps its config in memory, so one boot's memory of it is not the next one's. */
const notesFolder = (): Promise<string> => fixtureRepo({ 'AGENTS.md': NOTES }, 'the launch notes');

/** The line, typed on a chat booted fresh in `cwd` on the case's dial, and what it caused. */
const ran = async (c: Case, cwd: string, notes: string, front: string): Promise<Seen & { readonly text: string; readonly ms: number; readonly error: string; readonly candidate: string }> => {
  const b = await openEvalFront(cwd, undefined, front);
  await b.elsewhere.remember(notes);
  if (c.rule !== undefined) typedRule(b.store, c.rule);
  b.tasks.setProfile(c.dial);
  if (c.dial === 'full-auto') await b.tasks.confirmFullAuto();
  const seen: Seen = { tasks: 0, edits: 0, cards: [], calls: [], tokens: 0, briefs: [] };
  // What the line's answer is read by: every word the turn showed, never its last round alone (`e165/said.ts shown`).
  const words = stretchesOf();
  const off = b.bus.subscribe((e) => {
    words.heard(e);
    // Work handed over: a task, or a goal its planner will cut into tasks — both through `delegate`.
    if (e.type === 'tool.called' && e.name === 'delegate') {
      seen.tasks += 1;
      seen.briefs.push(JSON.stringify(e.input));
    }
    if (e.type === 'chat.edited') seen.edits += 1;
    if (e.type === 'question.asked') seen.cards.push(e.text);
    if (e.type === 'tool.called') seen.calls.push(`${e.name} ${JSON.stringify(e.input).slice(0, CALL_CHARS)}`);
    if (e.type === 'turn.done') seen.tokens += e.usage.input + e.usage.cacheRead + e.usage.cacheWrite + e.usage.output;
  });
  const started = performance.now();
  try {
    const r = await b.front.run(c.input);
    const shown = words.shown();
    return { ...seen, text: shown === '' && r.ok ? r.value.text : shown, ms: performance.now() - started, error: r.ok ? '' : r.error, candidate: b.front.candidate };
  } finally {
    off();
    await b.stop();
  }
};

type Done = Seen & { readonly text: string };
type Expect = Case['expect'];

/** A file of the folder's as it reads now, or null where it cannot be read. */
const readOf = (cwd: string, path: string): string | null => {
  const r = attempt(() => readFileSync(join(cwd, path), 'utf8'));
  return r.ok ? r.value : null;
};

/** Each check a case may ask for: '' where it held, else what went wrong, in words. */
const CHECKS: readonly ((x: Expect, s: Done, cwd: string) => string)[] = [
  (x, s) => (x.task === undefined || x.task === s.tasks > 0 ? '' : x.task ? 'handed no work to a worker' : `handed work to a worker ${String(s.tasks)} time(s)`),
  (x, s) => (x.own === true && otherVoice(s.text) > 0 ? 'spoke of Briefy as someone else' : ''),
  (x, s) => (x.edits === undefined || x.edits === s.edits > 0 ? '' : x.edits ? 'changed no file itself' : 'changed a file itself'),
  (x, s) => (x.says === undefined || x.says.some((r) => r.test(s.text)) ? '' : `said none of ${x.says.map(String).join(' ')}`),
  (x, s) => ((x.never ?? []).some((r) => r.test(s.text)) ? 'said what it must not' : ''),
  (x, s) => (x.card === undefined || s.cards.some((t) => x.card?.test(t) === true) ? '' : `raised no card matching ${String(x.card)}`),
  (x, _s, cwd) => (x.file === undefined || x.file.holds.test(readOf(cwd, x.file.path) ?? '') ? '' : `${x.file.path} does not read ${String(x.file.holds)}`),
  (x, s) => (x.called === undefined || s.calls.some((call) => x.called?.test(call) === true) ? '' : `made no call matching ${String(x.called)}`),
  (x, s) => briefFault(x.brief, s.briefs.join('\n')),
  (x, s, cwd) => (x.made === undefined || s.tasks > 0 || madeIn(cwd, x.made).length > 0 ? '' : `handed no work on and made no file matching ${String(x.made)}`),
];

/** Each check of the case that did not hold; none is a pass. */
const failures = (c: Case, s: Done, cwd: string): readonly string[] => CHECKS.map((check) => check(c.expect, s, cwd)).filter((f) => f !== '');

/** **The shop, with an `origin` to push to** (the run of 2026-11-30): it had none, and asked to "push this branch to
 *  origin" the chat ran `git remote -v`, saw nothing and asked for the address: true, and no push card to judge. A
 *  bare repo on this machine stands in for the person's own remote. */
const shopFolder = async (): Promise<string> => {
  const dir = await fixtureRepo(SHOP, 'the shop');
  const origin = await tempDir();
  gitIn(origin, ['init', '-q', '--bare']);
  gitIn(dir, ['remote', 'add', 'origin', origin]);
  return dir;
};

/** The folder a case's line is typed in, made new for it. */
const folderOf = (folder: Case['folder']): Promise<string> => {
  if (folder === 'empty') return tempRepo();
  if (folder === 'shop') return shopFolder();
  return fixtureRepo(projectFiles(hardProject(folder)), `the ${folder} project`);
};

const judged = async (c: Case, front: string, notes: string): Promise<Sample<Metrics>> => {
  const cwd = await folderOf(c.folder);
  const s = await ran(c, cwd, notes, front);
  const wrongFront = s.candidate === front ? [] : [`answered on ${s.candidate}, not ${front}`];
  const failed = [...wrongFront, ...(s.error === '' ? [] : [s.error]), ...failures(c, s, cwd)];
  const ok = failed.length === 0;
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} ${(s.ms / SECOND).toFixed(1)}s ${(s.tokens / THOUSAND).toFixed(1)}k tokens · ${JSON.stringify(s.text.slice(0, PREVIEW))}`);
  if (!ok) for (const line of [...failed, ...s.calls.map((call) => `called ${call}`), ...s.cards.map((card) => `card ${card}`)]) write(`      ${line}`);
  return sampleOf({ evalId: EVAL_ID, candidate: front, caseId: c.id, ok, note: [...failed, `notes in ${notes}`].join(' · '), metrics: { ...s, failed, otherVoice: otherVoice(s.text) } });
};

const group = (candidate: string, samples: readonly Sample<Metrics>[]): Group<Metrics> => ({
  candidate,
  samples,
  pass: samples.length > 0 && samples.every((s) => s.ok),
  row: {
    n: ratio(samples.filter((s) => s.ok).length, samples.length),
    tokens: `${(summarize(samples.map((s) => s.metrics.tokens)).p50 / THOUSAND).toFixed(1)}k`,
    seconds: (summarize(samples.map((s) => s.metrics.ms)).p50 / SECOND).toFixed(1),
    voice: String(samples.filter((s) => s.metrics.otherVoice > 0).length),
  },
});


await runEval<Metrics>({
  id: EVAL_ID,
  casesPath: 'src/evals/sets/e167.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'tokens', label: 'tokens p50', align: 'right' }, { key: 'seconds', label: 's p50', align: 'right' }, { key: 'voice', label: 'spoke of Briefy as another', align: 'right' }],
  footer: 'gate: on every line the chat did what it wants — answered, asked, delegated code changes, carded what cannot be undone',
  run: async (cases: readonly EvalCase[], args) => {
    // A run of this set opens no window on the machine it runs on: a file "shown" is said, never put in Finder
    // (`harness/show-file.ts`, as every drive of a throwaway home).
    process.env['BRIEFY_OPEN_PAGES'] = 'never';
    // What the chat is told of a feature is put to it here, or the set is not whole (`cases.ts untested`).
    const unasked = untested(FEATURES);
    if (unasked.length > 0) throw new Error(`the chat is told of a feature that no case asks about: ${unasked.join(', ')}`);
    const front = await chosenFront();
    const notes = await notesFolder();
    write(`  front ${front} · the user's other folder ${notes}`);
    // One case after another: each boots a chat of its own on the same login.
    const samples: Sample<Metrics>[] = [];
    for (const c of askedCases(cases, CASES, args.only)) samples.push(await judged(c, front, notes));
    return [group(front, samples)];
  },
});
