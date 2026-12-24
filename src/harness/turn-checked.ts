// A turn that made, changed or tried to file something ends with one line of facts Briefy measured, never the model's
// words: each declared check run after the last code change and who ran it, those Briefy has no result of, files made with their measures, work it could not file (`receipt`).
import type { EventBus, Stamped } from '../core/events.js';
import { isCode } from '../core/changes.js';
import { isObject } from '../core/schema.js';
import { madeThisTurn, type MadeFact } from './made-here.js';

/** The id prefix of the test run Briefy makes itself at a turn's end (`providers/turn-check.ts`): never a vendor's. */
export const CHECKED_ID = 'checked-';

type Declared = { readonly name: string; readonly run: string };
/** `ran`: each declared check run after the last code change, by name, with its own last exit, never a count read out of a runner's free text; `chat`: the chat's own call ran it, not Briefy. `unchecked`: the declared checks that cover the change and are not in `ran`. `unfiled`: the turn's delegate calls, where the turn filed nothing; 0 otherwise. `changed`: the turn itself changed code, which no review reads. */
export type Receipt = { readonly ran: readonly { readonly name: string; readonly ok: boolean; readonly chat: boolean }[]; readonly unchecked?: readonly string[]; readonly made: readonly MadeFact[]; readonly unfiled?: number; readonly changed?: boolean };

/** The line's whole length on the event, but for a first fact longer than it alone: a screen clips it to its own width. */
const RECEIPT_CHARS = 400;
const failedOutput = (output: unknown): boolean => isObject(output) && 'error' in output;
type Call = { readonly name: string; readonly input: Readonly<Record<string, unknown>> };
const EDIT_TOOLS: ReadonlySet<string> = new Set(['edit', 'edit_file']);
const commandOf = (c: Call): string => (typeof c.input['command'] === 'string' ? c.input['command'] : '');
const pathOf = (c: Call): string => (typeof c.input['path'] === 'string' ? c.input['path'] : '');
/** A shell line that ran, waited for to its end: one refused, or cut off at its time limit, neither passed nor failed. */
const waitedOut = (c: Call, output: unknown): boolean => c.name === 'shell' && c.input['background'] !== true && !(isObject(output) && (output['stopped'] === true || output['refused'] === true));
/** A shell line answered after the last code change: its call, its command and its end. */
type Shelled = { readonly id: string; readonly command: string; readonly ok: boolean };
/** The check a shell line ran and waited for, by name: the declared check whose command the line exactly is, so its
 *  exit is the check's (`npm test | tail` exits as `tail` does), or Briefy's own run, by its command. */
const checkOf = (s: Shelled, declared: readonly Declared[]): readonly string[] => [declared.find((c) => s.command.trim() === c.run.trim())?.name ?? (s.id.startsWith(CHECKED_ID) ? s.command : [])].flat();
/** Each check among `after` once, where it first ran, with its last exit: a red one stays beside a later green of another. */
const ranIn = (after: readonly Shelled[], declared: readonly Declared[]): Receipt['ran'] =>
  [...new Map(after.flatMap((s) => checkOf(s, declared).map((name) => [name, { name, ok: s.ok, chat: !s.id.startsWith(CHECKED_ID) }] as const))).values()];
/** **The turn's checks, heard off its own events**: each code change that went through, by an edit or a shell line
 *  (`chat.ran`), clears the shell lines heard before it; each waited-for line after it is kept, read once the turn ends. */
type Watch = { readonly calls: Map<string, Call>; codeChanged: boolean; after: Shelled[]; delegated: number };
const codeChanged = (w: Watch): void => { w.codeChanged = true; w.after = []; };
const answered = (w: Watch, e: Extract<Stamped, { type: 'tool.result' }>): void => {
  const call = w.calls.get(e.callId);
  w.calls.delete(e.callId);
  if (call === undefined) return;
  if (EDIT_TOOLS.has(call.name) && !failedOutput(e.output) && isCode(pathOf(call))) codeChanged(w);
  // Briefy's own run is made only over a code change, one a shell line made too, which no event here says.
  else if ((w.codeChanged || e.callId.startsWith(CHECKED_ID)) && waitedOut(call, e.output)) w.after.push({ id: e.callId, command: commandOf(call), ok: !failedOutput(e.output) });
};
const ownEvent = (w: Watch, e: Stamped): void => {
  if (e.type === 'tool.called') {
    w.calls.set(e.callId, { name: e.name, input: isObject(e.input) ? e.input : {} });
    if (e.name === 'delegate') w.delegated += 1;
  } else if (e.type === 'tool.result') answered(w, e);
  else if (e.type === 'chat.ran' && e.code === true) codeChanged(w);
};

/** `checks`: the declared checks, read as the turn starts; with none, only Briefy's own end-of-turn run counts.
 *  `filed`: whether the turn filed any work, read off the rows as it ends: a goal is announced after its call answers. */
export const receiptWatch = ({ bus, turnId, cwd = '', checks = Promise.resolve([]), filed = () => true }: { readonly bus: EventBus; readonly turnId: string; readonly cwd?: string | undefined; readonly checks?: Promise<readonly Declared[]> | undefined; readonly filed?: (() => boolean) | undefined }): { readonly take: () => Receipt; readonly off: () => void } => {
  const w: Watch = { calls: new Map(), codeChanged: false, after: [], delegated: 0 };
  let declared: readonly Declared[] = [];
  void checks.then((r) => { declared = r; }, () => undefined);
  const off = bus.subscribe((e: Stamped) => {
    if ('turnId' in e && e.turnId === turnId) ownEvent(w, e);
  });
  // A turn that ends in a failure takes nothing: what it measured goes with the watch.
  return { take: () => ({ ran: ranIn(w.after, declared), made: madeThisTurn(cwd, turnId), unfiled: w.delegated > 0 && !filed() ? w.delegated : 0, changed: w.codeChanged || w.after.some((s) => s.id.startsWith(CHECKED_ID)) }), off: () => { off(); madeThisTurn(cwd, turnId); } };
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

const ranSaid = (r: Receipt['ran'][number]): string => `${r.name} ${r.ok ? 'passed' : 'failed'}${r.chat ? ', run by the chat itself' : ''}`;
const fileSaid = (f: MadeFact): string => `${f.verb} ${f.path} (${f.facts.split(' · ').join(', ')})`;
const unfiledSaid = (n: number): string => `nothing was filed: delegate was called ${n === 1 ? 'once' : `${String(n)} times`}`;
const uncheckedSaid = ({ ran, unchecked = [] }: Receipt): readonly string[] => (ran.length > 0 && unchecked.length > 0 ? [`not checked by Briefy: ${unchecked.join(', ')}`] : []);
const NOT_REVIEWED = 'not reviewed';

/** **The receipt's one line**, failed checks first, or null where Briefy measured nothing. It says nothing of what it did not see. */
const receiptLine = (r: Receipt): string | null => {
  const parts = [...r.ran.filter((c) => !c.ok).map(ranSaid), ...((r.unfiled ?? 0) > 0 ? [unfiledSaid(r.unfiled ?? 0)] : []), ...r.ran.filter((c) => c.ok).map(ranSaid), ...uncheckedSaid(r), ...(r.changed === true ? [NOT_REVIEWED] : []), ...byPath(r.made).map(fileSaid)];
  const first = (n: number): string => `checked: ${[...parts.slice(0, n), ...(n < parts.length ? [`+${String(parts.length - n)} more`] : [])].join(' · ')}`;
  if (parts.length === 1 && r.changed === true) return NOT_REVIEWED;
  return parts.length === 0 ? null : parts.map((_, i) => first(parts.length - i)).find((said) => said.length <= RECEIPT_CHARS) ?? first(1);
};

/** The receipt as `turn.done` carries it: absent where there is none, so older readers see the event they knew. */
export const receiptOf = (r: Receipt): { readonly receipt?: string } => {
  const said = receiptLine(r);
  return said === null ? {} : { receipt: said };
};
