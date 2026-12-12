// **How a turn ended, in facts** (S55, S66). A turn whose rounds ran out, or whose answer had no words, says what it ran
// and what is left (`unfinished`); a turn cut under it says how, after how long, and what it had done (`cut`). Neither
// reads the answer's words: an answer that ends "let me file the fix now" with no call is the answer, as written — the
// person reads it and says "go on" (the owner's pick, 2026-12-12: Briefy adds facts beside the words, never rewrites them
// or sends the model back for what they seem to promise).

const NAME = /^[\w.:-]{1,64}$/u;

/** Each tool once, with how often: `recall ×3, board`. */
const counted = (names: readonly string[]): string => {
  const times = new Map<string, number>();
  for (const name of names) if (NAME.test(name)) times.set(name, (times.get(name) ?? 0) + 1);
  return [...times].map(([name, n]) => (n === 1 ? name : `${name} ×${String(n)}`)).join(', ');
};

const whyOf = (rounds: number | null): string => (rounds === null ? 'The answer came back with no words.' : `Out of tool rounds (${String(rounds)}) before the answer was done.`);

/** **A turn never ends in silence** (S66). Its tool rounds spent with the model still calling, or its last answer
 *  without a word, it says what it ran — the calls, by name — and what is left: the calls it asked for and was not
 *  let run, or the answer itself. Names only: a call's input may hold a key, and none goes into
 *  the words or the history. `rounds` is the cap the turn hit, null where it hit none. */
export const unfinished = (o: { readonly ran: readonly string[]; readonly unrun: readonly string[]; readonly rounds: number | null }): string => {
  const ran = counted(o.ran);
  const unrun = counted(o.unrun);
  const left = unrun === '' ? 'the answer itself, from what ran' : `${unrun} (asked for, not run)`;
  return `${whyOf(o.rounds)} Ran: ${ran === '' ? 'no tool' : ran}. Left: ${left}. Say “go on” to carry it on.`;
};

const MS_PER_S = 1000;
/** **A cut turn says it was cut, and what it had done** (S55): a new line cut the chat's running turn, 54 s of work
 *  lost, and the turn ended on a bare word. `why` is how it was cut; then how long it had run, the tools it ran — by
 *  name, as `unfinished` says them — and whether the words it had said stand. */
/** `open`: the calls the cut found still running, said apart: a call waiting on a card ran nothing, and "Ran: delegate"
 *  over one told the chat — and through it the owner — that a task had been filed (the third walk, 2026-11-28). */
export const cut = (o: { readonly why: string; readonly ran: readonly string[]; readonly open?: readonly string[]; readonly said: boolean; readonly ms: number }): string => {
  const ran = counted(o.ran);
  const open = counted(o.open ?? []);
  const unfinishedCalls = open === '' ? '' : ` Not finished: ${open} — nothing came of it.`;
  return `${o.why}, ${String(Math.round(o.ms / MS_PER_S))} s in. Ran: ${ran === '' ? 'no tool' : ran}.${unfinishedCalls} ${o.said ? 'Its words so far stand.' : 'It had said nothing yet.'}`;
};
