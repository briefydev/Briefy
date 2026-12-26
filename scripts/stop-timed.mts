// How long a stop takes before the next line is with the model, on each path a chat turn runs on
// (`src/providers/stop-fixture.ts`): the real CLIs and a key's turn, all against a stand-in model on loopback. No login
// is read and nothing leaves the machine.
//
//   bun scripts/stop-timed.mts          about two minutes; one table, and under it what could not be measured
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Chat, Held, Model, Path, Reply } from '../src/providers/stop-fixture.js';

// Set before any module of Briefy's reads them: throwaway homes, and no key of this shell's.
const root = mkdtempSync(join(tmpdir(), 'briefy-stop-'));
for (const [name, dir] of [['HOME', 'home'], ['BRIEFY_HOME', 'briefy']] as const) { process.env[name] = join(root, dir); mkdirSync(join(root, dir)); }
for (const name of Object.keys(process.env)) if (name.endsWith('_KEY') || name.endsWith('_TOKEN')) Reflect.deleteProperty(process.env, name);
const { standFor } = await import('../src/providers/stop-fixture.js');

const RUNS = 5;
/** How long a session waits for a stopped turn (`DRAIN_MS` in `src/providers`). */
const LIMIT_MS = 10_000;
/** From the moment a case waits for to its stop. */
const SETTLE_MS = 300;
const MOMENT_MS = 30_000;
const WHOLE_MS = 200_000;

const CASES = {
  words: 'a  words streaming', thought: 'b  thinking, no words yet', shell: 'c1 shell: sleep 30', stubborn: 'c2 shell ignoring SIGTERM',
  ends: 'd1 tool ending on its signal', ignores: 'd2 tool ignoring its signal', steered: 'e  a steered line waiting',
} as const;
type Case = keyof typeof CASES;
type Run = { readonly ended: number; readonly sent: number | null; readonly signalled: boolean };
type Row = { readonly path: string; readonly kind: Case; readonly runs: Run[]; failed: string | null };
type Lane = { readonly model: Model; readonly path: Path; readonly id: string; readonly chat: Chat; readonly held: Held };

const within = async <T,>(what: string, wait: Promise<T>): Promise<T> => {
  const clock = new AbortController();
  const late = sleep(MOMENT_MS, null, { signal: clock.signal }).then(() => { throw new Error(`${what} took over ${String(MOMENT_MS / 1000)} s`); }, () => new Promise<never>(() => undefined));
  try { return await Promise.race([wait, late]); } finally { clock.abort(); }
};
const appears = async (file: string, until: AbortSignal): Promise<void> => { while (!existsSync(file) && !until.aborted) await sleep(20); };

/** What the model answers a case's line with, and the moment the stop comes after. */
const setUp = (lane: Lane, kind: Case, o: { readonly line: string; readonly file: string; readonly begun: Promise<void>; readonly stop: AbortSignal }): { readonly reply: Reply; readonly moment: Promise<unknown> } => {
  if (kind === 'words' || kind === 'steered') return { reply: 'words', moment: o.begun };
  if (kind === 'thought') return { reply: 'thought', moment: lane.model.asked(o.line) };
  if (kind === 'ends' || kind === 'ignores') return { reply: lane.path.hold, moment: o.begun };
  const { shell } = lane.path;
  if (shell === undefined) throw new Error('this path runs no shell of a CLI');
  return { reply: shell(`${kind === 'stubborn' ? "trap '' TERM; " : ''}echo up > '${o.file}'; sleep 30`), moment: appears(o.file, o.stop) };
};

/** One stop, and the next line: both timed from the stop. */
const stopped = async (lane: Lane, kind: Case, n: number): Promise<Run> => {
  const { model, chat, held } = lane, mark = `${lane.id}-${kind}-${String(n)}.`, [line, next] = [`go-${mark}`, `next-${mark}`];
  const stop = new AbortController(), begun = Promise.withResolvers<void>();
  Object.assign(held, { begun: begun.resolve, ends: kind === 'ends', signalled: false });
  const { reply, moment } = setUp(lane, kind, { line, file: join(root, `up-${mark}txt`), begun: begun.promise, stop: stop.signal });
  model.answers(line, reply);
  const turn = chat.say(line, { signal: stop.signal, heard: begun.resolve });
  try {
    await within('the moment to stop at', Promise.race([moment, turn.then((why) => { throw new Error(`the turn ended before its stop: ${why || 'with no error'}`); })]));
    await sleep(SETTLE_MS);
    if (kind === 'steered' && !(await chat.steer(`also-${mark}`))) throw new Error('the CLI took no steered line');
  } catch (cause) { stop.abort(); await turn; throw cause; }
  const at = performance.now();
  stop.abort();
  await turn;
  const ended = performance.now() - at, after = chat.say(next);
  const sent = await within('the next line', Promise.race([model.asked(next).then((came) => came - at), after.then(() => null)]));
  await within('the next answer', after);
  if (sent === null) await chat.renew();
  return { ended, sent, signalled: held.signalled };
};

const rows: Row[] = [];
/** One chat's cases, one after another. Its first line proves the path before anything is timed. */
const laneOf = async (model: Model, path: Path, kinds: readonly Case[]): Promise<void> => {
  const mine = kinds.map((kind): Row => ({ path: path.name, kind, runs: [], failed: null })), held: Held = { begun: () => undefined, ends: true, signalled: false };
  rows.push(...mine);
  const id = `${path.name}-${kinds.join('')}`.replaceAll('-', '_');
  const chat = path.open(id, held), lane: Lane = { model, path, id, chat, held };
  const warm = await within('the first answer', chat.say(`next-${id}-warm-0.`)).catch(String);
  for (const row of mine) {
    if (warm !== '') { row.failed = `the path did not answer: ${warm}`; continue; }
    try { for (let n = 1; n <= RUNS; n += 1) row.runs.push(await stopped(lane, row.kind, n)); }
    catch (cause) { row.failed = String(cause); await chat.renew(); }
  }
};

const ms = (n: number | undefined): string => (n === undefined ? '-' : String(Math.round(n)));
const spread = (times: readonly number[]): readonly [string, string] => { const sorted = times.toSorted((a, b) => a - b); return [ms(sorted[Math.floor(sorted.length / 2)]), ms(sorted.at(-1))]; };
const cells = ({ path, kind, runs }: Row): readonly string[] => {
  const sent = runs.flatMap((r) => (r.sent === null ? [] : [r.sent])), of = (n: number): string => `${String(n)}/${String(runs.length)}`;
  const tool = kind === 'ends' || kind === 'ignores';
  return [path, CASES[kind], String(runs.length), ...spread(runs.map((r) => r.ended)), ...spread(sent), of(sent.length), path === 'key' ? '-' : of(runs.filter((r) => r.ended >= LIMIT_MS).length), tool ? of(runs.filter((r) => r.signalled).length) : '-'];
};
const print = (): void => {
  const table = [['path', 'case', 'runs', 'ended med', 'ended max', 'sent med', 'sent max', 'sent', 'limit hit', 'signal'], ...rows.map(cells)];
  const widths = (table[0] ?? []).map((_, i) => Math.max(...table.map((r) => r[i]?.length ?? 0)));
  for (const r of table) console.log(r.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
  for (const r of rows) if (r.failed !== null) console.log(`not measured whole: ${r.path}, ${CASES[r.kind]}: ${r.failed}`);
};
const finish = (): never => { print(); process.exit(rows.every((r) => r.runs.length === RUNS) ? 0 : 1); };

const { model, clis, key, versions } = await standFor(root);
for (const line of versions) console.log(line);
setTimeout(() => { console.log(`stopped after ${String(WHOLE_MS / 1000)} s`); finish(); }, WHOLE_MS);
// The quick cases first, one chat a path; then those that may meet the limit, each in a chat of its own, side by side.
const quick: readonly Case[] = ['words', 'thought', 'ends'], slow: readonly Case[] = ['shell', 'stubborn', 'ignores'];
await Promise.all([...clis.map((path) => laneOf(model, path, [...quick, 'steered'])), laneOf(model, key, quick)]);
await Promise.all([...slow.flatMap((kind) => clis.map((path) => laneOf(model, path, [kind]))), laneOf(model, key, ['ignores'])]);
finish();
