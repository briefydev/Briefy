import type { Ref } from '../src/browser/protocol.js';
/** Original target meanings, retained in the isolated world for this document alone. */
export type Guard = Readonly<Record<string, string>>;
/** What a press goes with, as the payment script reads it (`content-payment.ts`). */
type Paid = Pick<Ref, 'pays' | 'form' | 'beside'>;
/** A control as it stands now: what it means, and what its press goes with. */
type Control = { readonly el: Element; readonly guard: Guard; readonly paid: Paid };
type GuardMark = {
  readonly remember: (guards: ReadonlyMap<string, Guard>, refs: readonly (Paid & Pick<Ref, 'ref'>)[]) => string;
  readonly changed: (ref: string, now: Guard, observation?: string) => string | null;
  readonly heir: (ref: string, observation: string, controls: readonly Control[]) => Element | null;
  /** Whether the control under a ref is another than the one that observation read there. */
  readonly tookOver: (ref: string, observation: string) => boolean;
};

/** Injected as a function: every runtime dependency belongs inside this body. */
export const installGuards = (): void => {
  const MARK = '__briefyGuards';
  if (Reflect.has(globalThis, MARK)) return;
  const HISTORY_LIMIT = 128, DOCUMENT_WORDS = 4, RADIX = 36, VALUE_MAX = 60, HALF = 2;
  const documentId = [...crypto.getRandomValues(new Uint32Array(DOCUMENT_WORDS))].map((n) => n.toString(RADIX)).join('-');
  /** What was read, on which address, and what each control's press went with. */
  type Reading = { readonly count: number; readonly guards: ReadonlyMap<string, Guard>; readonly at: string; readonly paid: ReadonlyMap<string, string> };
  const paidSaid = ({ pays, form = [], beside = [] }: Paid): string => JSON.stringify({ pays: pays === true, form, beside });
  const history = new Map<string, Reading>();
  let latest: ReadonlyMap<string, Guard> = new Map();
  /** How many readings there were when another control took a ref over. */
  const taken = new Map<string, number>();
  let observed = 0;
  const isSame = (a: Guard, b: Guard): boolean => Object.keys({ ...a, ...b }).every((key) => a[key] === b[key]);
  const remember: GuardMark['remember'] = (guards, refs) => {
    const observation = `${documentId}:${String(++observed)}`;
    // A control read again as it was keeps the one copy: most of a page is the same from read to read.
    latest = new Map([...guards].map(([ref, guard]) => { const was = latest.get(ref); return [ref, was !== undefined && isSame(was, guard) ? was : guard]; }));
    history.set(observation, { count: observed, guards: latest, at: location.href, paid: new Map(refs.map((r) => [r.ref, paidSaid(r)])) });
    const oldest = history.keys().next().value;
    if (history.size > HISTORY_LIMIT && oldest !== undefined) history.delete(oldest);
    return observation;
  };
  /** The first field that is not as it was read. Turned on since is the same control: words typed in a chat's box turn
   *  its Send on, and the click itself refuses one that is off. */
  const movedField = (was: Guard, now: Guard): string | undefined => Object.keys(was).find((key) => was[key] !== now[key] && !(key === 'disabled' && now[key] === 'no'));
  const guardsOf = (observation: string | undefined): ReadonlyMap<string, Guard> => (observation === undefined ? latest : history.get(observation)?.guards ?? new Map<string, Guard>());
  const changed = (ref: string, now: Guard, observation?: string): string | null => {
    const was = guardsOf(observation).get(ref);
    if (was === undefined) return observation === undefined ? null : 'the original observation is missing, expired, or belongs to another document';
    const field = movedField(was, now);
    if (field === undefined) return null;
    const a = was[field] ?? '', b = now[field] ?? '';
    let at = 0;
    while (at < a.length && a[at] === b[at]) at += 1;
    const from = Math.max(0, at - VALUE_MAX / HALF);
    const said = (value: string): string => {
      const tail = value.slice(from);
      return `"${from > 0 ? '…' : ''}${tail.length <= VALUE_MAX ? tail : `${tail.slice(0, VALUE_MAX - 1)}…`}"`;
    };
    return `${field} ${said(a)} → ${said(b)}`;
  };
  /** What a ref meant when it was read, where another control may stand for it: one with a name of its own, alone in it
   *  then, on the address the page still shows. */
  const replaceable = (ref: string, observation: string): Guard | null => {
    const read = history.get(observation);
    if (read?.at !== location.href) return null;
    const was = read.guards.get(ref);
    return was !== undefined && was['name'] !== '' && [...read.guards.values()].filter((g) => alike(g, was)).length === 1 ? was : null;
  };
  const alike = (a: Guard, b: Guard): boolean => a['role'] === b['role'] && a['name'] === b['name'];
  /** The control that took the place of one no longer in the document: a page that draws its controls again puts a new
   *  element where the old one stood. The only one of that role and name now, the same in every other field, whose
   *  press goes with what the old one's did and pays nothing; anything less is for a new plan to choose. */
  const heir: GuardMark['heir'] = (ref, observation, controls) => {
    const was = replaceable(ref, observation);
    const [one, ...others] = was === null ? [] : controls.filter((c) => alike(c.guard, was));
    if (was === null || one === undefined || others.length > 0 || one.paid.pays === true) return null;
    if (movedField(was, one.guard) !== undefined || history.get(observation)?.paid.get(ref) !== paidSaid(one.paid)) return null;
    taken.set(ref, observed);
    return one.el;
  };
  const tookOver: GuardMark['tookOver'] = (ref, observation) => { const at = taken.get(ref); return at !== undefined && at >= (history.get(observation)?.count ?? 0); };
  const mark: GuardMark = { remember, changed, heir, tookOver };
  Reflect.set(globalThis, MARK, mark);
};
