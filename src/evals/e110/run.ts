// E110 — decisions with numbers (T27, tasks 2026-09-20). A decision is filed in one shape — the choice, what it
// was chosen over, and the numbers that settled it — and a choice with no because is a project fact, said back
// with the shape. `/decisions` prints the repo's ledger newest first, above what briefy decided on its own. And
// the reviewer cites the ledger: on E12's stand — a fixture repo, a scripted worker, a scripted reviewer that finds
// nothing — a diff that flips a decided default gets exactly one finding, on the file and line, naming the
// decision and its numbers; a diff that changes something else gets none. Deterministic, no vendor.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../../core/events.js';
import type { Booted } from '../../harness/boot.js';
import { DECISION_SHAPE } from '../../memory/kinds.js';
import { listMemories } from '../../memory/view.js';
import { toolCtx } from '../../tools/fixture.js';
import { remember } from '../../tools/remember.js';
import type { Capability, SpawnOptions, WorkerAdapter } from '../../workers/adapter.js';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';
import { askedOf, bootScriptedMany, capabilityNamed, caseGroup, held, OK_COLUMN, oneActAdapter, reportWith, runEval, runOne, untilQuiet, write, type Checks, type WorkerEvent } from '../kit.js';

const FILE = 'src/config.ts';
const CHOSEN = 'export const ROW_GAP = 1;\n';
const FLIPPED = 'export const ROW_GAP = 0;\n';
const ELSEWHERE = 'export const ROW_GAP = 1;\nexport const INDENT = 3;\n';

/** The four measured choices already in the code's comments (row 4), in the ledger's shape: the sidebar's pitch
 *  (`ui/screens/cockpit-sidebar.ts`), the project card in the brief (`harness/brief.ts`), the wheel's chunks
 *  (`engine/wheel.ts`) and the local eye (`browser/eye-install.ts`). Filed here by the `remember` tool, as the
 *  owner files them once on the live daemon. */
const BACKFILL: readonly string[] = [
  'ROW_GAP = 1 over ROW_GAP = 0 because pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44 · T14, 2026-09-17)',
  'the project card in the brief over the card only in the rules file because 1 exploratory call before the first edit instead of 5 on E19, 1 run per arm (E19, 2026-08-27)',
  'wheel rows owed and paid by halves on the motion clock over a paint per report because the owner’s trace lands chunks of 1 and 8 at 5–60 ms gaps and the eye reads it as fluctuation on the scroll trace, 1 trace (T21, 2026-09-17)',
  'Holo-3.1-0.8B at Q8 on llama.cpp b11052 over a larger or a cloud eye because 20 of 20 looks right at 1.22 s a look on the eye bench, 20 looks (T2 notes/research-eyes-2026-09.md, 2026-09-19)',
];
const FOUR = BACKFILL.length;
const BARE = 'ROW_GAP = 1 over ROW_GAP = 0';

const IMPLEMENTER: Capability = capabilityNamed('codex', 'plan');
const REVIEWER: Capability = capabilityNamed('raw-openai', 'api');
const SETTLE_MS = 300;
const WAIT_MS = 15_000;

/** The id an ack names — the store's own, past whatever the scan at boot already filed. */
const idIn = (ack: string): string => /\bm(\d+)\b/u.exec(ack)?.[1] ?? '';
/** The curator's plain ack for a fact kept as what it was filed as. */
const isKept = (ack: string): boolean => idIn(ack) !== '' && ack === `kept m${idIn(ack)}`;
/** Newest first: every id below the one before it. */
const descending = (ids: readonly number[]): boolean => ids.every((id, i) => i === 0 || id < (ids[i - 1] ?? 0));

/** The `remember` tool on this boot's own curator and store: what the front's model calls. */
const keep = (b: Booted, text: string, kind: 'decision' | 'project' = 'decision'): Promise<string> =>
  remember.invoke({ text, kind }, { ...toolCtx(b.repo), repo: b.repo, store: b.store, curator: b.curator, bus: b.bus }).then((r) => (r.ok ? String(r.value) : r.error));

const stand = async (): Promise<Booted> => {
  const repo = await fixtureRepo({ 'package.json': '{ "name": "e110" }\n', [FILE]: CHOSEN }, 'base');
  return bootScriptedMany([worker(IMPLEMENTER, FLIPPED), worker(REVIEWER, FLIPPED)], repo);
};

/** Row 1: the shape. No because → a project fact with the shape said back; with one → a decision, its why split
 *  off; typed in the chat as `remember: X over Y because Z` → a decision too. */
const shape = async (): Promise<Checks & { readonly ok: boolean }> => {
  const b = await stand();
  const refused = await keep(b, BARE);
  const kept = await keep(b, BACKFILL[0] ?? '');
  const typed = await b.front.run(`remember: ${BACKFILL[1] ?? ''}`);
  const decisions = listMemories(b.store, { kind: 'decision', repo: b.repo });
  const facts = listMemories(b.store, { kind: 'project', repo: b.repo });
  await b.stop();
  write(`  refused: ${refused}`);
  return held([
    ['a decision with no because is kept as a project fact, with the shape said back', refused === `kept m${idIn(refused)} as a project fact, not a decision — a decision says why: ${DECISION_SHAPE}`],
    ['the tool’s description names the shape', remember.description.includes(DECISION_SHAPE)],
    ['a decision with its because is kept as one', isKept(kept)],
    ['a decision typed in the chat is kept as one', typed.ok && isKept(typed.value.text)],
    ['the ledger holds the two, the choice split from its why', decisions.map((m) => `${m.text} | ${m.why}`).join('\n') === [`${BARE} | pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44 · T14, 2026-09-17)`, 'the project card in the brief over the card only in the rules file | 1 exploratory call before the first edit instead of 5 on E19, 1 run per arm (E19, 2026-08-27)'].join('\n')],
    ['the choice with no because is a project fact', facts.map((m) => m.text).includes(BARE)],
  ]);
};

/** Row 2 and row 4: the four filed by the tool, `/decisions` lists them newest first, above the digest. */
const ledger = async (): Promise<Checks & { readonly ok: boolean }> => {
  const b = await stand();
  const empty = await b.front.run('/decisions');
  const acks = await Promise.all(BACKFILL.map((line) => keep(b, line)));
  const said = await b.front.run('/decisions');
  await b.stop();
  const lines = said.ok ? said.value.text.split('\n') : [];
  const listed = lines.slice(1, 1 + FOUR);
  const ids = listed.map((l) => Number(idIn(l)));
  write(`  /decisions:\n${lines.map((l) => `    ${l}`).join('\n')}`);
  return held([
    ['empty, /decisions says the shape', empty.ok && empty.value.text.startsWith(`nothing decided with numbers yet · remember one as "${DECISION_SHAPE}"`)],
    ['the four are kept by the remember tool', acks.every(isKept)],
    ['/decisions opens with the ledger', lines[0] === 'decided in this repo, newest first:'],
    ['…the four, newest first, each with its because and its day', listed.length === FOUR && descending(ids) && listed.every((l) => l.includes(' — because ') && /· \d{4}-\d{2}-\d{2}$/u.test(l))],
    ['…the numbers on each line', listed.map((l) => l.replace(/^m\d+ /u, '').replace(/ · \d{4}-\d{2}-\d{2}$/u, '')).join('\n') === [...BACKFILL].reverse().map((t) => t.replace(' because ', ' — because ')).join('\n')],
    ['…and the digest under it', lines.includes('briefy has decided nothing for you yet: nothing was answered, allowed or parked without asking you')],
  ]);
};

/** One script, two roles: the implementer writes what the case says and commits; the reviewer finds nothing. */
const worker = (capability: Capability, writes: string): WorkerAdapter =>
  oneActAdapter((o: SpawnOptions, brief: string): WorkerEvent => {
    if (askedOf(brief).startsWith('Review the change')) return reportWith('read it, nothing to say', []);
    writeFileSync(join(o.cwd, FILE), writes);
    commitAll(o.cwd, 'change the config');
    return reportWith('changed the config', [FILE]);
  }, capability);

type Verdict = Extract<Stamped, { type: 'task.reviewed' }>;

/** A finished task under review on this stand, waited for: the verdict the room gets. */
const reviewedOn = async (b: Booted, id: string, line: string): Promise<Verdict | null> => {
  const verdicts: Verdict[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'task.reviewed') verdicts.push(e);
  });
  const quiet = untilQuiet(b.bus, SETTLE_MS, () => verdicts.length > 0);
  await runOne(b, id, line);
  await Promise.race([quiet, new Promise<void>((r) => setTimeout(r, WAIT_MS))]);
  return verdicts[0] ?? null;
};

/** E12's stand with one decision on its ledger and a scripted worker that writes `writes`: the verdict its
 *  review reaches, and the ack the decision was kept with. */
const played = async (id: string, line: string, writes: string): Promise<{ readonly ack: string; readonly verdict: Verdict | null }> => {
  const b = await bootScriptedMany([worker(IMPLEMENTER, writes), worker(REVIEWER, writes)], await fixtureRepo({ 'package.json': '{ "name": "e110" }\n', [FILE]: CHOSEN }, 'base'));
  await b.tasks.setReviewMode('on');
  b.tasks.pin(id, 'codex');
  await b.front.chooseRole('reviewer', 'raw-openai');
  const ack = await keep(b, BACKFILL[0] ?? '');
  const verdict = await reviewedOn(b, id, line);
  await b.stop();
  return { ack, verdict };
};

/** Row 3: on E12's stand, a diff that flips the decided default is one finding naming the decision; a diff that
 *  adds something beside it is none. */
const NONE = { path: '', line: 0, severity: '', claim: '' };
const revert = async (): Promise<Checks & { readonly ok: boolean }> => {
  const flipped = await played('e110-01', 'tighten the sidebar pitch', FLIPPED);
  const beside = await played('e110-02', 'add an indent to the config', ELSEWHERE);
  const found = flipped.verdict?.findings ?? [];
  const first = found[0] ?? NONE;
  const other = beside.verdict?.findings ?? null;
  write(`  flipped: ${JSON.stringify(found)}\n  beside: ${JSON.stringify(other)}`);
  return held([
    ['the decision is on the ledger', isKept(flipped.ack)],
    ['the flip is reviewed, and gets exactly one finding', found.length === 1],
    ['…on the file and the line', `${first.path}:${String(first.line)}` === `${FILE}:1`],
    ['…naming the decision and its numbers, asking for new ones', first.claim === `undoes decision m${idIn(flipped.ack)} "${BARE}" — this was measured: pitch 2 fails 22 of 27 herdr captures on E44, 27 captures (E44 · T14, 2026-09-17) · new numbers?`],
    ['…as a must-fix, shown and not auto-fixed', `${first.severity} ${String(flipped.verdict?.blockers)} ${flipped.verdict?.fixTaskId ?? '?'}` === 'must-fix 0 '],
    ['a change beside the decided default is reviewed and gets none', other?.length === 0],
  ]);
};

await runEval<Checks>({
  id: 'e110',
  casesPath: 'src/evals/sets/e110.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks', align: 'right' }],
  footer: 'gate: a decision without a because is a project fact with the shape said back · /decisions lists the four newest first · on E12’s stand a diff that flips a decided default gets exactly one finding naming it',
  run: async () => [await caseGroup('e110', 'decisions', [['e110-shape', shape], ['e110-ledger', ledger], ['e110-revert', revert]])],
});
