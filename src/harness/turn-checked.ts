// **Done, with what Briefy itself checked** (the win plan's proof section, 2026-12-03): no product shows a harness-run
// receipt beside "done", and one developer found 65-69% of agent "done" claims had no passing test after the last edit.
// So a turn that made or changed something ends with one short line of facts Briefy measured itself — never the
// model's words: the tests run after the last code change and how they ended (a chat line that was a check the folder
// declares, or the run the chat's checked hook made at its end, `providers/`), and each file the turn's lines and edits made with its
// measures (`made-here.ts`). It reads nothing into the person's words, and never says what it did not see. `turn.done` carries it (`receipt`), and the screen draws it under the turn's end.
import { extname } from 'node:path';
import type { EventBus, Stamped } from '../core/events.js';
import { isObject } from '../core/schema.js';
import { madeThisTurn, type MadeFact } from './made-here.js';

/** The extensions of source code. Docs, media, data and settings are not here: a change to them alone is not code. */
const CODE: ReadonlySet<string> = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala',
  'swift', 'm', 'mm', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'fs', 'vb', 'php', 'ex', 'exs', 'erl', 'zig', 'dart', 'lua', 'clj', 'hs', 'ml', 'sh',
]);
export const isCode = (path: string): boolean => CODE.has(extname(path).slice(1).toLowerCase());

/** The id prefix of the test run Briefy makes itself at a turn's end (the chat's checked hook, `providers/`): never a vendor's. */
export const CHECKED_ID = 'checked-';

/** How the last test run after the last code change ended: its exit, the one thing every runner says the same way. A
 *  count read out of a runner's free text was a guess: after `cargo test` it said "tests 0 passed" (2026-12-10). */
type Tested = { readonly ok: boolean };
export type Receipt = { readonly tested: Tested | null; readonly made: readonly MadeFact[] };

/** The line's whole length on the event: a screen clips it to its own width. */
const RECEIPT_CHARS = 400;
const failedOutput = (output: unknown): boolean => isObject(output) && 'error' in output;

/** A test run's end, off its result: passed or failed. */
const testedOf = (output: unknown): Tested => ({ ok: !failedOutput(output) });

type Call = { readonly name: string; readonly input: Readonly<Record<string, unknown>> };
const EDIT_TOOLS: ReadonlySet<string> = new Set(['edit', 'edit_file']);
const commandOf = (c: Call): string => (typeof c.input['command'] === 'string' ? c.input['command'] : '');
const pathOf = (c: Call): string => (typeof c.input['path'] === 'string' ? c.input['path'] : '');
/** A shell line answered after the last code change: its call, its command and its end. */
type Shelled = { readonly id: string; readonly command: string; readonly tested: Tested };
/** A shell line that ran a check and waited for it: Briefy's own run, or a line that is exactly the command of a check
 *  the folder declares (`runs`), so its exit is the check's: `npm test | tail` exits as `tail` does. */
const ranCheck = (s: Shelled, runs: readonly string[]): boolean => s.id.startsWith(CHECKED_ID) || runs.some((run) => s.command.trim() === run.trim());
/** **The turn's checks, heard off its own events**: each code change that went through clears the shell lines heard
 *  before it, and each waited-for shell line after it is kept, read against the declared checks once the turn ends. */
type Watch = { readonly calls: Map<string, Call>; codeChanged: boolean; after: Shelled[] };
/** A call's answer: a code change that went through clears what came before, a shell line after one is kept. */
const answered = (w: Watch, e: Extract<Stamped, { type: 'tool.result' }>): void => {
  const call = w.calls.get(e.callId);
  w.calls.delete(e.callId);
  if (call === undefined) return;
  if (EDIT_TOOLS.has(call.name) && !failedOutput(e.output) && isCode(pathOf(call))) { w.codeChanged = true; w.after = []; }
  else if (w.codeChanged && call.name === 'shell' && call.input['background'] !== true) w.after.push({ id: e.callId, command: commandOf(call), tested: testedOf(e.output) });
};

/** `runs`: the commands of the checks the folder declares, read as the turn starts — none where it declares none, and
 *  then only Briefy's own end-of-turn run counts as a test run. */
export const receiptWatch = (bus: EventBus, turnId: string, runs: Promise<readonly string[]> = Promise.resolve([])): { readonly take: () => Receipt; readonly off: () => void } => {
  const w: Watch = { calls: new Map(), codeChanged: false, after: [] };
  let declared: readonly string[] = [];
  void runs.then((r) => { declared = r; }, () => undefined);
  const off = bus.subscribe((e: Stamped) => {
    if (e.type === 'tool.called' && e.turnId === turnId) w.calls.set(e.callId, { name: e.name, input: isObject(e.input) ? e.input : {} });
    if (e.type === 'tool.result' && e.turnId === turnId) answered(w, e);
  });
  // A turn that ends in a failure takes nothing: what it measured goes with the watch.
  return { take: () => ({ tested: w.after.filter((s) => ranCheck(s, declared)).at(-1)?.tested ?? null, made: madeThisTurn(turnId) }), off: () => { off(); madeThisTurn(turnId); } };
};

/** One fact a file, its first word kept: a file made and changed again is still made. */
const byPath = (made: readonly MadeFact[]): readonly MadeFact[] => {
  const files = new Map<string, MadeFact>();
  for (const f of made) {
    const was = files.get(f.path);
    files.set(f.path, was === undefined ? f : { ...f, verb: was.verb === 'made' ? 'made' : f.verb });
  }
  return [...files.values()];
};

const testsSaid = (t: Tested): string => `tests ${t.ok ? 'passed' : 'failed'}`;
const fileSaid = (f: MadeFact): string => `${f.verb} ${f.path} (${f.facts.split(' · ').join(', ')})`;

/** **The receipt's one line**, or null where Briefy measured nothing: the tests, then each file with its measures. It
 *  says nothing of what it did not see: "no test ran" stood under fourteen passing ones (2026-12-15). */
const receiptLine = (r: Receipt): string | null => {
  const parts = [...(r.tested === null ? [] : [testsSaid(r.tested)]), ...byPath(r.made).map(fileSaid)];
  if (parts.length === 0) return null;
  const whole = `checked: ${parts.join(' · ')}`;
  return whole.length <= RECEIPT_CHARS ? whole : `${whole.slice(0, RECEIPT_CHARS - 1)}…`;
};

/** The receipt as `turn.done` carries it: absent where there is none, so older readers see the event they knew. */
export const receiptOf = (r: Receipt): { readonly receipt?: string } => {
  const said = receiptLine(r);
  return said === null ? {} : { receipt: said };
};
