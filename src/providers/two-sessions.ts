// **One chat, two sessions of its CLI**: the person's own lines run as them (`yours`), and every other line in Briefy's
// sandbox. Each session keeps the launch it was opened with for its whole life, so no line restarts the other's, and a
// command one of them left running goes on. The sandbox is the default: a turn runs as the person only where it is said
// to be theirs and the CLI took the dial's permission mode, and whatever fails on the way there runs in the sandbox.
import { withAbort } from '../core/abort.js';
import type { Stamped } from '../core/events.js'; import type { CliTask } from '../core/chat-work.js';
import { SET_TO_SANDBOX } from '../core/own-work.js';
import { tryCatch } from '../core/result.js';
import type { AsYou, Launch, OpenedOn, Provider, StreamEvent } from './types.js';

/** One session: `permits` puts a permission mode to it, and answers null where the CLI took it, else why not, as it said.
 *  `tookUp`: whether what it opened has the chat's turns, where that is known only once `permits` has opened it. */
export type Seat = { readonly provider: Provider; readonly permits: (mode: string) => Promise<string | null>; readonly tookUp?: () => boolean; /** Whether its conversation is still there, where one can end with its process: asked as a turn sits. */ readonly holds?: (turn: AbortSignal) => Promise<boolean> };
type Seats = {
  /** `mine`: whether the turn running now is this session's. */
  readonly open: (launch: Launch, on: OpenedOn, mine: () => boolean) => Seat;
  /** The CLI's permission mode for the dial as it stands. */
  readonly mode: () => string;
  /** The chat's turn as it stands, by its id. */
  readonly turn: () => string;
  /** Claude Code's, where none is given. */
  readonly words?: SeatWords;
};
/** What the chat says of a line it runs in the sandbox: `boxed`, with why; `refused`, that why where the CLI would not. */
type SeatWords = { readonly boxed: (why: string) => string; readonly refused: (mode: string, why: string) => string };
/** …where both sessions run as the person, and only whose words a session holds sets the two apart. */
const FILED_WORDS: SeatWords = { boxed: (why) => `The tasks this turn files start in Briefy’s sandbox: ${why}`, refused: (_mode, why) => why };
type Sat = Awaited<ReturnType<NonNullable<Provider['sits']>>>;
const BOXED: Sat = { launch: 'sandbox', holds: true };

/** Which session a turn runs on, on a path that has two; nothing where it has one. */
export const satOn = async (provider: Provider, turn: Parameters<NonNullable<Provider['sits']>>[0], signal: AbortSignal): Promise<Partial<Sat>> => (await provider.sits?.(turn, signal)) ?? {};

/** Whose rows have always named their launch: one that does not is no session's. */
const NAMES_LAUNCH = 'codex';
/** What the chat opens on, off the newest row a CLI's saved conversation left: both sessions', where it had two. */
export const openedOn = (row: Stamped | undefined, by: string | undefined): OpenedOn => {
  if (row?.type !== 'front.saved' || row.by !== by) return { resume: null };
  if (by === NAMES_LAUNCH && row.launch === undefined) return { resume: null };
  const { id: resume, totals, other } = row, twin = other === undefined ? undefined : { resume: other.id, totals: other.totals };
  if (row.launch === 'yours') return { ...(twin ?? { resume: null }), yours: { resume, totals } };
  return { resume, totals, ...(twin === undefined ? {} : { yours: twin }) };
};

/** The conversations of `by` a chat goes on in, by the newest row its folder left. */
export const savedOf = (row: Stamped | undefined, by: string): readonly string[] => {
  const on = openedOn(row, by);
  return [on.resume, on.yours?.resume].filter((id) => typeof id === 'string');
};

/** Said before the first command that runs so (`tools/as-you.ts`). */
export const CHECKED = {
  kind: 'no sandbox',
  text: 'What you type here runs as you, with your logins, outside Briefy’s sandbox, and so does the work it leads to. Claude Code’s own permission mode decides each command and asks you on a card where it is not sure. Git asks you at a push on which it runs its pre-push hook. Briefy asks first at a publish, a secret or a delete past the project that it reads in the command itself; inside a script it can miss one.',
} as const;
/** The dial's word where the chat's newest turn ran as the person (`ui/status.ts`): who decides each command, or whose it is.
 *  `asks`: what the CLI asks of comes to Briefy, and no mode of its own checks a command. */
export const asYouWord = (dial: string, { asks = false }: { readonly asks?: boolean } = {}): string => (dial === 'full-auto' && !asks ? 'full-auto · Claude checks' : `${dial} · runs as you`);

/** How long the person's own session may take to start and to answer before their line runs in the sandbox. */
const SIT_MS = 30_000;
const CLAUDE_WORDS: SeatWords = {
  boxed: (why) => `This turn runs in Briefy’s sandbox: ${why}`,
  refused: (mode, why) => `Claude Code did not take its ${mode} mode (${why})${mode === 'auto' ? '. On auto-edits or manual you decide each step, and your own lines’ commands run as you.' : ''}`,
};

type Row = NonNullable<Parameters<Parameters<NonNullable<Provider['saved']>['named']>[0]>[2]>;
type Listener<K extends 'hears' | 'speaks' | 'owns' | 'tune' | 'timers' | 'work'> = Parameters<NonNullable<Provider[K]>>[0];
type Heard = { named?: Parameters<NonNullable<Provider['saved']>['named']>[0]; hears?: Listener<'hears'>; speaks?: Listener<'speaks'>; owns?: Listener<'owns'>; level?: Listener<'tune'>; timers?: Listener<'timers'>; work?: Listener<'work'>;
  /** Each seat's background work as its CLI last listed it: the chat's is both. */
  lists?: Map<Launch, readonly CliTask[]> };

/** A session opened, and heard for as long as it lives. */
const opener = (o: Seats, heard: Heard, last: () => { readonly launch: Launch; readonly turn: string }) => (launch: Launch, on: OpenedOn): Seat => {
  const seat = o.open(launch, on, () => last().launch === launch && last().turn === o.turn()), { provider } = seat;
  provider.hears?.((line) => { if (last().launch === launch) heard.hears?.(line); });
  provider.speaks?.((stop) => heard.speaks?.(stop) ?? (() => undefined));
  provider.owns?.((id) => { heard.owns?.(id, launch); });
  provider.timers?.((session, timers) => { heard.timers?.(session, timers); });
  provider.work?.((tasks) => { heard.lists = new Map(heard.lists).set(launch, tasks); heard.work?.([...heard.lists.values()].flat()); });
  return seat;
};

/** **The person's own session**: opened for their first line, or ahead of it, on the conversation it saved; on none where
 *  the CLI has that one no longer. One that failed is let go, and the next line opens it again on what it saved, or as new
 *  (`blank`) where it saves none. Once let go, nothing asked of it before opens it again. */
const yoursOn = (open: (on: OpenedOn) => Seat, o: { readonly mode: () => string; readonly level: () => Heard['level']; readonly refused: SeatWords['refused']; readonly blank: () => void }, first: OpenedOn) => {
  let seat: Promise<Seat> | null = null, on = first, holds = false, live: Seat | null = null, closings = 0;
  /** The conversation it last had: one its CLI said it lacks is named until a new one is, since a start that failed proves nothing. */
  let had = first;
  /** Throws where it was let go after `since`. */
  const still = (since: number): void => { if (closings !== since) throw new Error(SET_TO_SANDBOX); };
  const start = async (): Promise<Seat> => {
    const since = closings, opened = live = open(on);
    const kept = await opened.provider.saved?.kept?.();
    still(since);
    holds = kept === 'held';
    if (kept === 'gone') {
      await opened.provider.close();
      still(since);
      on = { resume: null };
      return start();
    }
    const at = o.level();
    if (at !== undefined) await opened.provider.tune?.(at);
    return opened;
  };
  /** A saved conversation its CLI did not open is named no more, and the new one in its place was told nothing. */
  const held = (): boolean => {
    holds = live?.tookUp?.() ?? holds;
    if (!holds && live?.tookUp !== undefined && on.resume !== null) { on = { resume: null }; o.blank(); }
    return holds;
  };
  const letGo = async (): Promise<void> => {
    const last = live;
    [seat, live] = [null, null];
    closings += 1;
    if (last !== null && last.provider.saved === undefined) o.blank();
    await tryCatch(async () => last?.provider.close());
  };
  return {
    live: () => live, had: () => had, letGo, start: () => seat ??= start(),
    saved: (id: string, totals: OpenedOn['totals']) => { on = had = { resume: id, totals }; holds = true; },
    /** A whole turn is in its conversation from then on, where its CLI names none it saved. */
    answered: () => { if (live !== null && live.provider.saved === undefined) holds = true; },
    /** Its seat once it took the dial's mode, thrown with why where it did not; tried once more on a new process where
     *  the old one had ended. One that is only slow keeps its process once it has answered: commands it left running are in it. */
    took: async (signal: AbortSignal): Promise<Sat> => {
      let since = closings;
      const put = async (): Promise<string | null> => (await (seat ??= start())).permits(o.mode());
      const ask = async (): Promise<string | null> => {
        signal.throwIfAborted();
        still(since);
        const answer = await withAbort(put(), signal);
        still(since);
        return answer;
      };
      let said = await tryCatch(ask);
      if (!said.ok && !signal.aborted && closings === since) { const closing = letGo(); since = closings; await closing; said = await tryCatch(ask); }
      if (!said.ok) {
        still(since);
        if (!signal.aborted || !holds) await letGo();
        throw said.error;
      }
      if (said.value !== null) throw new Error(o.refused(o.mode(), said.value));
      return { launch: 'yours', holds: held() };
    },
  };
};

export const twoSeats = (o: Seats, on: OpenedOn): Provider => {
  const heard: Heard = {}, threads: Record<Launch, object> = { sandbox: {}, yours: {} }, said = new Set<string>(), words = o.words ?? CLAUDE_WORDS;
  /** The one answer to which session a turn is on, given once as it sits: whatever asks later reads it. */
  let last: { readonly launch: Launch; readonly turn: string } = { launch: 'sandbox', turn: '' };
  let running: Provider | null = null, closed = false, notes: string[] = [];
  const open = opener(o, heard, () => last);
  let boxAt: OpenedOn = { resume: on.resume, totals: on.totals }, boxHad = boxAt;
  const otherOf = (at: OpenedOn): Pick<Row, 'other'> => (at.resume === null ? {} : { other: { id: at.resume, totals: at.totals } });
  const boxed = (): Seat => {
    const seat = open('sandbox', boxAt);
    seat.provider.saved?.named((id, totals, of) => { boxAt = boxHad = { resume: id, totals }; heard.named?.(id, totals, { ...of, ...otherOf(yours.had()) }); });
    return seat;
  };
  const yours = yoursOn((from) => {
    const seat = open('yours', from);
    seat.provider.saved?.named((id, totals) => { yours.saved(id, totals); heard.named?.(id, totals, { launch: 'yours', ...otherOf(boxHad) }); });
    return seat;
  }, { mode: o.mode, level: () => heard.level, refused: words.refused, blank: () => { threads.yours = {}; } }, on.yours ?? { resume: null });
  let box = boxed();
  const noted = (why: string): void => { if (!said.has(why)) { said.add(why); notes.push(why); } };
  const seated = async (turn: AbortSignal): Promise<Sat> => {
    const sat = await tryCatch(() => yours.took(AbortSignal.any([turn, AbortSignal.timeout(SIT_MS)])));
    if (turn.aborted) return BOXED;
    if (!sat.ok) { noted(words.boxed(sat.error.message)); return BOXED; }
    said.clear();
    return sat.value;
  };
  const seatOf = (launch: Launch): Seat | null => (launch === 'yours' ? yours.live() : box);
  /** The seat, and whether its session says it still has the chat, where it can say. */
  const standing = async (sat: Sat, turn: AbortSignal): Promise<Sat> => {
    const holds = await seatOf(sat.launch)?.holds?.(turn);
    return holds === undefined ? sat : turn.aborted ? BOXED : { ...sat, holds };
  };
  const sits: NonNullable<Provider['sits']> = async ({ mine, why }, signal) => {
    if (!mine && why !== undefined) noted(words.boxed(why));
    const turn = o.turn(), at = mine && !closed ? await seated(signal) : BOXED;
    // Its session may ask the user something as it says what it holds, on this turn.
    last = { launch: at.launch, turn };
    const sat = await standing(at, signal);
    last = { launch: sat.launch, turn };
    return sat;
  };
  const seat = (): Launch => (last.turn === o.turn() ? last.launch : 'sandbox');
  const now = (): Provider => ((last.launch === 'yours' ? yours.live() : null) ?? box).provider;
  async function* stream(...[req, signal = new AbortController().signal]: Parameters<Provider['stream']>): AsyncGenerator<StreamEvent> {
    // A turn runs where it sat. One that did not sit here as it says sits now.
    if (last.turn !== o.turn() || last.launch !== (req.launch ?? 'sandbox')) await sits({ mine: req.launch === 'yours' }, signal);
    const told = notes;
    notes = [];
    for (const text of told) yield { type: 'unmodeled', kind: 'sandbox', text };
    running = now();
    const own = running !== box.provider;
    try {
      for await (const event of running.stream(req, signal)) {
        if (own && event.type === 'done') yours.answered();
        yield event;
      }
    } finally { running = null; }
  }
  const { saved, show } = box.provider;
  return {
    ...box.provider,
    stream, sits, seat, threadOf: (launch = 'sandbox') => seatOf(launch)?.provider.threadOf?.(launch) ?? threads[launch],
    expects: () => { if (!closed) void yours.start().catch(() => undefined); },
    unseats: () => { last = { launch: 'sandbox', turn: '' }; return yours.letGo(); },
    // A line joins the answer being written, whichever session writes it, and no other: between two there is none.
    steer: (text, ref) => running?.steer?.(text, ref) ?? Promise.resolve(false),
    unsteer: (text) => running?.unsteer?.(text) ?? Promise.resolve(false),
    ...(show === undefined ? {} : { show: (images) => running?.show?.(images) ?? Promise.resolve(false) }),
    commands: () => now().commands?.() ?? Promise.resolve([]),
    billed: (req, signal) => now().billed?.(req, signal) ?? Promise.resolve(null),
    tune: async (level) => {
      heard.level = level;
      for (const seat of [box, yours.live()]) await seat?.provider.tune?.(level);
    },
    hears: (listener) => { heard.hears = listener; },
    speaks: (listener) => { heard.speaks = listener; },
    owns: (listener) => { heard.owns = listener; },
    timers: (listener) => { heard.timers = listener; }, work: (listener) => { heard.work = listener; },
    ...(saved === undefined ? {} : { saved: {
      named: (listener) => { heard.named = listener; },
      kept: () => box.provider.saved?.kept?.() ?? Promise.resolve('new'),
      anew: async ({ blank }) => {
        await tryCatch(() => box.provider.close());
        if (blank) boxAt = { resume: null };
        if (!closed) box = boxed();
      },
    } }),
    close: async () => {
      closed = true;
      await Promise.all([box.provider.close(), yours.live()?.provider.close()]);
    },
  };
};

/** The two sessions of a chat on a CLI that runs both as the person. */
export const filingSeats = ({ dial, turn }: Pick<AsYou, 'dial' | 'turn'>, open: Seats['open'], on: OpenedOn): Provider =>
  twoSeats({ mode: dial, turn, words: FILED_WORDS, open }, on);
