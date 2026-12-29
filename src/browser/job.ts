// A goal as it goes, told to whoever shows it: each step as it is made and as it comes back, what the goal is at between
// them, and how it ended. It wraps the tab's hands and the doors of a goal, so neither way of driving one knows of it.
import type { Job, JobStep } from '../core/job.js';
import { shortened } from '../core/phrase.js';
import type { Result } from '../core/result.js';
import type { Outcome } from '../drive/drive.js';
import type { Acted, ActStep, Look, Receipt } from '../drive/hands.js';
import type { PlanStep } from '../drive/plan.js';
import type { Driven } from './execute.js';
import { siteSaid, stepWords, typedSeen, whySaid, type StepWords } from './job-words.js';

/** `hide` takes the secrets Briefy knows out of a text. */
export type JobTold = { readonly tell: (job: Job) => void; readonly hide: (text: string) => string };
export const UNTOLD: JobTold = { tell: () => undefined, hide: (text) => text };

/** How many steps are sent; the earliest go first, and are counted. */
const MOST_STEPS = 200;
const MOST_CHARS = 120;
const DECIDING = { text: 'Deciding what to do next' }, READING = { text: 'Reading the page' }, CHECKING = { text: 'Checking the page' };
const WAITING = { text: 'Waiting for you', user: true } as const, SETTLING = { text: 'Waiting for the page' };

type Now = NonNullable<Job['now']>;
type Open = { readonly step: PlanStep; readonly words: StepWords; readonly row: { at: JobStep } };
type Mark = { readonly state: 'done' | 'failed' | 'unknown'; readonly note?: string | undefined; readonly typed?: string | null };

const markOf = (r: Receipt, now: Acted['look']): Mark => {
  if (r.outcome === 'failed' || r.outcome === 'held') return { state: 'failed', note: r.why };
  if (r.outcome === 'unknown') return { state: 'unknown' };
  return { state: 'done', typed: typedSeen(r.step, now), ...(r.outcome === 'not as expected' ? { note: 'The page did not show what was expected' } : {}) };
};

export type JobView = {
  /** The hands on where the goal starts, telling each step they make. */
  readonly open: (hands: () => Promise<Result<Driven, string>>) => Promise<Result<Driven, string>>;
  readonly asking: <A extends unknown[], R>(ask: (...args: A) => Promise<R>) => (...args: A) => Promise<R>;
  readonly checking: <A extends unknown[], R>(ask: (...args: A) => Promise<R>) => (...args: A) => Promise<R>;
  readonly ended: (r: Result<Outcome, string>, stopped: boolean) => void;
};

/** `theirs`: whether the tab is one the user's extension holds. */
export const jobOn = ({ tell, hide }: JobTold, o: { readonly start: string; readonly theirs: () => boolean }): JobView => {
  const began = Date.now(), rows: Open['row'][] = [], sites = new Set<string>([siteSaid(o.start)]);
  let made = 0, site = siteSaid(o.start), tab: number | undefined, now: Now | undefined = { text: 'Getting ready' }, end: 'done' | 'not done' | 'stopped' | undefined;
  /** The step that opened the page about to be read, which its title then names. */
  let opened: Open['row'] | null = null;
  const clean = (text: string): string => shortened(hide(text), MOST_CHARS);
  const say = (at?: Now): void => {
    now = at;
    const steps = rows.slice(-MOST_STEPS).map((r) => r.at);
    tell({ site, sites: [...sites], ms: Date.now() - began, steps, ...(steps.length === rows.length ? {} : { earlier: rows.length - steps.length }), ...(tab === undefined || !o.theirs() ? {} : { tab }), ...(now === undefined ? {} : { now }), ...(end === undefined ? {} : { end }) });
  };
  const during = <A extends unknown[], R>(at: Now, ask: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    say(at);
    try {
      return await ask(...args);
    } finally {
      say(DECIDING);
    }
  };

  const begin = (steps: readonly PlanStep[], on?: Look): readonly (Open | null)[] => {
    opened = null;
    const batch = steps.map((step): Open | null => {
      const words = stepWords(step, on);
      if (words === null) return null;
      made += 1;
      const row = { at: { id: String(made), state: 'running' as const, did: words.verb.doing, what: clean(words.what) } };
      rows.push(row);
      return { step, words, row };
    });
    say(batch.every((s) => s === null) ? SETTLING : undefined);
    return batch;
  };
  const mark = ({ step, words, row }: Open, m: Mark): void => {
    const what = m.typed === undefined || m.typed === null ? row.at.what : `"${clean(m.typed)}"`;
    const did = m.typed === undefined || m.typed === null ? words.verb[m.state === 'failed' ? 'not' : 'did'] : 'Typed';
    const note = m.state === 'unknown' ? 'It may have been sent, and its result is not known' : m.note === undefined ? undefined : clean(whySaid(m.note, step, words.what));
    row.at = { id: row.at.id, state: m.state, did, what, ...(note === undefined ? {} : { note }) };
  };
  /** What came of a batch, a step each; those after the last one told were not made. */
  const settle = (batch: readonly (Open | null)[], marks: readonly Mark[]): void => {
    for (const [i, s] of batch.entries()) {
      const m = marks[i];
      if (s === null) continue;
      if (m === undefined) rows.splice(rows.indexOf(s.row), 1);
      else mark(s, m);
    }
    const last = batch[marks.length - 1];
    if (last?.step.step === 'navigate' && marks.at(-1)?.state === 'done') opened = last.row;
  };
  const saw = (look: Look): void => {
    tab = look.kept.tabId;
    site = siteSaid(look.where);
    sites.add(site);
    if (opened !== null && look.title.trim() !== '') opened.at = { ...opened.at, what: clean(look.title) };
    opened = null;
  };
  /** Each receipt's mark. The answer to a dialog goes out with the press that opens it: where that press is in doubt, so
   *  is its answer, which then has no receipt. */
  const told = (steps: readonly ActStep[], { receipts, look }: Acted): readonly Mark[] => [
    ...receipts.map((r) => markOf(r, look)),
    ...(receipts.at(-1)?.outcome === 'unknown' && steps[receipts.length]?.step === 'dialog' ? [{ state: 'unknown' as const }] : []),
  ];
  /** Steps that went out together: `done` of them made, and why the next was not. */
  const upTo = (done: number, error: string): readonly Mark[] => [...Array.from({ length: done }, (): Mark => ({ state: 'done' })), ...(error === '' ? [] : [{ state: 'failed' as const, note: error }])];

  const onHands = (h: Driven): Driven => ({
    ...h,
    navigate: async (url) => {
      const batch = begin([{ step: 'navigate', url }]), went = await h.navigate(url);
      settle(batch, went.ok ? upTo(1, '') : upTo(0, went.error));
      say(DECIDING);
      return went;
    },
    run: async (steps, basis) => {
      const batch = begin(steps, basis), ran = await h.run(steps, basis);
      settle(batch, ran.ok ? upTo(ran.value.done, ran.value.error) : steps.map(() => ({ state: 'unknown' })));
      say(DECIDING);
      return ran;
    },
    act: async (steps: readonly ActStep[], basis) => {
      const batch = begin(steps, basis), acted = await h.act(steps, basis);
      settle(batch, acted.ok ? told(steps, acted.value) : upTo(0, acted.error));
      if (acted.ok) saw(acted.value.look);
      say(DECIDING);
      return acted;
    },
    look: async (find) => {
      say(READING);
      const looked = await h.look(find);
      if (looked.ok) saw(looked.value);
      say(DECIDING);
      return looked;
    },
  });
  say(now);
  return {
    open: async (hands) => {
      const batch = begin([{ step: 'navigate', url: o.start }]), got = await hands();
      if (got.ok) tab = got.value.tabId;
      settle(batch, got.ok ? upTo(1, '') : upTo(0, got.error));
      say(DECIDING);
      return got.ok ? { ...got, value: onHands(got.value) } : got;
    },
    asking: (ask) => during(WAITING, ask),
    checking: (ask) => during(CHECKING, ask),
    ended: (r, stopped) => {
      const reached = r.ok && (r.value.done || r.value.ended?.by === 'done');
      end = stopped || (r.ok && r.value.ended?.by === 'stopped') ? 'stopped' : reached ? 'done' : 'not done';
      say();
    },
  };
};
