// **What became of a named line** (front-door E1, docs/research/front-door-2026-10-27.md C1 `action.get`/`action.list`):
// a script that names its line (`briefy say --request-id`) and lost the answer could only send the line again to learn
// what happened — a filing it no longer had the words of, or a line a stopped Briefy took, it could not ask about at
// all. Each named line is in the store (`memory/store-requests.ts`); these read it back, never run anything: its
// words, where it is — still being answered, answered, refused, or cut by a Briefy that stopped — what it answered,
// and the tasks it filed. A page of them newest first, and an empty page said as one.
import { boardPageParams, joinParams, turnResult, type RequestRow } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import type { RequestPage, RequestStore } from '../memory/store-requests.js';
import { taking, type Handler } from './taking.js';
import { answeredYet, REF_CUT, storedAnswer, type KeptLines } from './turn-join.js';
import { goalStatus } from './goal-report.js';

/** What `action.get` answers for a request id no line was ever taken under here. */
export const NO_REQUEST = 'no request by that id here — none was sent under it, or it is older than the requests kept';

type Kept = RequestPage['rows'][number];

type Base = Pick<RequestRow, 'ref' | 'input' | 'at'>;

/** A line with no answer yet — none kept, or only the word of the tasks it filed so far (`turn-join.ts cutFiled`):
 *  still being answered here, else cut, those tasks named either way. */
const unanswered = (base: Base, kept: Pick<KeptLines, 'holds'>, so: { readonly text: string; readonly filed: readonly string[] } | null): RequestRow =>
  kept.holds(base.ref) ? { ...base, phase: 'taken', answer: '', filed: [...(so?.filed ?? [])] } : { ...base, phase: 'cut', answer: so?.text ?? REF_CUT, filed: [...(so?.filed ?? [])] };

/** A kept line as a script reads it: an answer read back from the store, else whether this daemon still answers it. */
const rowOf = (k: Kept, kept: Pick<KeptLines, 'holds'>): RequestRow => {
  const base = { ref: k.ref, input: k.input, at: k.at };
  if (k.answer === null) return unanswered(base, kept, null);
  const said = storedAnswer(k.answer);
  if (!said.ok) return { ...base, phase: said.error === REF_CUT ? 'cut' : 'refused', answer: said.error, filed: [] };
  const turn = turnResult.safeParse(said.value);
  const { text, filed = [], tasks } = turn.success ? turn.data : turnResult.parse({});
  const so = { text, filed };
  return answeredYet(k.answer) ? { ...base, phase: 'answered', answer: text, filed, ...(tasks === undefined ? {} : { tasks }) } : unanswered(base, kept, so);
};

const withGoal = <T extends { readonly filed: readonly string[] }>(value: T, goal: string | undefined): T & { readonly goal?: string } =>
  goal === undefined || value.filed.length > 0 ? value : { ...value, goal };

/** The parent links a named request to its goal even before the planner files a task and after a restart. */
export const withRequestGoal = <T extends { readonly filed: readonly string[] }>(store: Pick<RequestStore, 'findRequest'>, repo: string, ref: string | undefined, value: T): Result<T & { readonly goal?: string }, string> => {
  if (ref === undefined || value.filed.length > 0) return ok(value);
  const request = store.findRequest(repo, ref, 'goal');
  return request.ok ? ok(withGoal(value, request.value?.goal)) : err(request.error.message);
};

/** `action.get {ref}` and `action.list {limit?, after?}`: this repo's named lines, read from the store. */
export const requestHandlers = (store: Pick<RequestStore, 'findRequest' | 'requestsIn'> & Parameters<typeof goalStatus>[0], repo: string, kept: Pick<KeptLines, 'holds'>): readonly (readonly [string, Handler])[] => [
  ['action.get', taking(joinParams, 'action.get needs {ref}', ({ ref }) => {
    const found = store.findRequest(repo, ref, 'goal');
    if (!found.ok) return err(found.error.message);
    if (found.value === null) return err(`${NO_REQUEST}: ${ref}`);
    const row = withGoal(rowOf({ ...found.value, ref }, kept), found.value.goal);
    if (row.goal === undefined || row.phase !== 'answered') return ok(row);
    const current = goalStatus(store, repo, row.goal, []);
    if (!current.ok) return current;
    return ok(current.value?.browserReport ? { ...row, answer: current.value.text } : row);
  })],
  ['action.list', taking(boardPageParams.optional(), "action.list needs {limit?: a whole number above 0, after?: the last page's next}", (page) => {
    const read = store.requestsIn(repo, page ?? {});
    return read.ok ? ok({ rows: read.value.rows.map((r) => rowOf(r, kept)), next: read.value.next }) : err(read.error.message);
  })],
];
