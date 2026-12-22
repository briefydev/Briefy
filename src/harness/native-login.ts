// One daemon-wide usage decision and problem card for every repo. Default is advisory; tokens are recorded activity.
import { ONE_WEEK, type NativeUsage } from '../core/meter.js';
import { err, ok, type Result } from '../core/result.js';
import { localMinute } from '../core/time.js';
import { faulted } from '../core/fault.js';
import { NATIVE_REFUSED, nativeUnread, usageUntil } from '../core/words.js';
import { stopNativeOwner } from '../providers/native-owner.js';
import { nativeSession } from '../providers/native-session.js';
import { nativeLimits, nativeLimitNotice, type NativeLimits } from '../providers/native-limits.js';
import { useNativeControl, type NativeControl } from '../providers/native-control.js';
import type { AppServer } from '../providers/codex-app.js';
import type { Config } from '../core/config.js';
import type { Shared } from './boot.js';
import { nativeSettings } from './native-settings.js';

const MS_PER_MINUTE = 60000;
const HEADS_UP = 85;
const FULL = 100;
const KEEP = 'Keep going';
const STOP = 'Stop here';
const FIX = 'I’ll fix it';
const SEEN = 'OK';
const PROBLEM = 'native-codex-problem';
/** A week's card id, and the key that takes it down (`ask.ts withdraw` closes by that key, not by id). */
const weekId = (resets: number): string => `native-week-${String(resets)}`;
// Its saves are field maps it builds from the config it read: the function form is not needed here (`ConfigPatch`).
type Deps = Pick<Shared, 'config' | 'store' | 'asker'> & { readonly save: (patch: Partial<Config>) => Promise<void> };
const decided = (choice: string): boolean => ['keep-going', 'stop'].includes(choice);
const empty: NativeLimits = { limits: [], ordinary: null, spendStopped: false, at: 0, unread: null };
/** A shut window has nothing to fix or keep going past: say so, and when it opens (null: Codex has not said). */
const shutWords = (opens: number | null): string => `Your Codex usage window is shut${opens === null ? '; Codex has not said when it opens' : ` until ${localMinute(opens)}`}. Codex takes no new turns until then. Briefy has not switched to a key or another login, and there is nothing to fix.`;

/** The week card: a full week is shut until its reset, with nothing to keep going past; below that, keep going or stop. */
const weekCard = (used: number, resets: number): { readonly text: string; readonly options: readonly string[] } => used >= FULL
  ? { text: shutWords(resets), options: [SEEN] }
  : { text: `Your Codex account has used ${String(used)}% of its week. Briefy’s recorded use is shown separately in its meter. Keep going or stop new Briefy turns until this week resets?`, options: [KEEP, STOP] };

export const nativeLogin = (d: Deps): NativeControl => {
  let limits = empty;
  let owner: AppServer | null = null;
  let unwatch: (() => void) | null = null;
  let reading: Promise<Result<void, string>> | null = null;
  let notice: Promise<void> | null = null;
  let noticeFor: number | null = null;
  let problem = '';
  let fault: string | null = null;
  let halting: Promise<Result<void, string>> | null = null;
  // Codex's own "usage unavailable" with no spend stop is a shut window: the latest reset of a full window is when it opens.
  const shut = (why: string): { readonly opens: number | null } | null => {
    if (!why.startsWith(NATIVE_REFUSED.usage) || limits.spendStopped) return null;
    const full = limits.limits.filter((w) => w.used >= FULL && w.resets > Date.now()).map((w) => w.resets);
    return { opens: full.length === 0 ? null : Math.max(...full) };
  };
  const showProblem = (why: string): void => {
    const closed = shut(why);
    const text = closed === null ? `${why}\n\nThe native login choice is unchanged. Fix this, then retry the same task or chat turn.` : shutWords(closed.opens);
    if (problem === text) return;
    d.asker.withdraw(PROBLEM);
    const w = week();
    if (closed !== null && w !== undefined) d.asker.withdraw(weekId(w.identity));
    problem = text;
    void d.asker.ask(text, [closed === null ? FIX : SEEN], { id: PROBLEM, kind: 'question', stopsWithTurn: PROBLEM, kept: true });
  };
  const week = () => {
    const w = limits.limits.find((w) => w.minutes === ONE_WEEK && w.resets > Date.now());
    return w === undefined ? undefined : { ...w, identity: limits.weekReset ?? w.resets };
  };
  /** When included usage comes back: the latest spent window's reset, else the soonest reset, read again then. */
  const reopens = (): number | null => {
    const open = limits.limits.filter((w) => w.resets > Date.now()), spent = open.filter((w) => w.used >= FULL);
    return spent.length > 0 ? Math.max(...spent.map((w) => w.resets)) : open.length > 0 ? Math.min(...open.map((w) => w.resets)) : null;
  };
  const headsUp = async (): Promise<void> => {
    const w = week();
    if (w === undefined || w.used < HEADS_UP) return;
    const choice = d.config().nativeCodex;
    if (choice.noticeReset === w.identity && decided(choice.noticeChoice)) return;
    if (noticeFor === w.identity) return;
    noticeFor = w.identity;
    await d.save({ nativeCodex: { ...choice, noticeReset: w.identity, noticeChoice: 'pending' } });
    const card = weekCard(w.used, w.resets);
    const answer = await d.asker.ask(card.text, card.options, { id: weekId(w.identity), kind: 'question', stopsWithTurn: weekId(w.identity) });
    if (![KEEP, STOP].includes(answer)) return;
    if (week()?.identity !== w.identity) return;
    await d.save({ nativeCodex: { ...d.config().nativeCodex, noticeReset: w.identity, noticeChoice: answer === STOP ? 'stop' : 'keep-going' } });
  };
  let saving = Promise.resolve();
  const rememberLimits = (): Promise<void> => {
    const next = saving.then(async () => {
      const previous = d.config().nativeCodex;
      if (previous.ordinaryAllowed !== limits.ordinary || previous.spendStopped !== limits.spendStopped) await d.save({ nativeCodex: { ...previous, ordinaryAllowed: limits.ordinary, spendStopped: limits.spendStopped } });
    });
    saving = next.catch(() => undefined);
    return next;
  };
  const observedLimits = (raw: unknown): void => {
    limits = nativeLimitNotice(raw, limits, Date.now(), d.config().nativeCodex.noticeReset);
    void rememberLimits().then(() => {
      if (d.config().nativeCodex.enabled && stopped() === null) notice ??= headsUp().finally(() => { notice = null; });
    }).catch(() => { showProblem('Briefy could not save the native Codex usage state. Restore access to its settings file, restart Briefy and retry.'); });
  };
  const refresh = async (): Promise<Result<void, string>> => {
    const session = await nativeSession();
    if (!session.ok) return session;
    if (owner !== session.value.server) {
      unwatch?.();
      owner = session.value.server;
      unwatch = owner.watch((n) => { if (n.method === 'account/rateLimits/updated') observedLimits(n.params['rateLimits']); });
    }
    const previous = d.config().nativeCodex;
    const baseline = limits.at === 0 ? { ...limits, ordinary: previous.ordinaryAllowed, spendStopped: previous.spendStopped } : limits;
    const read = await nativeLimits(owner, baseline, previous.noticeReset);
    if (!read.ok) return read;
    limits = read.value;
    await rememberLimits();
    return ok(undefined);
  };
  const stopped = (): string | null => {
    if (limits.ordinary === false) return usageUntil(reopens());
    if (limits.spendStopped) return NATIVE_REFUSED.usage;
    const w = week(), setting = d.config().nativeCodex;
    if (w === undefined) return setting.stopAt === null ? null : nativeUnread(limits.unread);
    if (setting.noticeReset === w.identity && setting.noticeChoice === 'stop') return NATIVE_REFUSED.chosen;
    return setting.stopAt !== null && w.used >= setting.stopAt ? `${NATIVE_REFUSED.reached}${String(setting.stopAt)}% has been reached. Change or switch it off in Settings to continue, or wait for the reset.` : null;
  };
  return {
    halt: (why) => {
      fault = why; showProblem(why);
      return halting ??= owner === null ? Promise.resolve(err('Restart Briefy to recover its native owner safely.')) : stopNativeOwner(owner).then((r) => { if (!r.ok) showProblem(r.error); return r; });
    },
    configure: (words) => nativeSettings(d, words),
    problem: showProblem,
    admit: async () => {
      if (fault !== null) return err(fault);
      if (!d.config().nativeCodex.enabled) return err(NATIVE_REFUSED.off);
      reading ??= refresh().finally(() => { reading = null; });
      const refreshed = await reading;
      if (!refreshed.ok) { showProblem(refreshed.error); return refreshed; }
      const why = stopped();
      if (why !== null) { showProblem(why); return limits.ordinary === false || limits.spendStopped ? faulted(why, { cause: { kind: 'limit', resetsAt: reopens() } }) : err(why); }
      notice ??= headsUp().finally(() => { notice = null; });
      problem = ''; d.asker.withdraw(PROBLEM);
      return ok(undefined);
    },
    view: () => {
      if (!d.config().nativeCodex.enabled) return Promise.resolve(null);
      const w = week();
      const since = w === undefined ? Date.now() - ONE_WEEK * MS_PER_MINUTE : w.resets - ONE_WEEK * MS_PER_MINUTE;
      const rows = d.store.usage({ since });
      if (!rows.ok) { showProblem('Briefy cannot read its recorded weekly use. Restore access to its local store and retry.'); return Promise.resolve(null); }
      const own = rows.value.filter((r) => r.workerId.startsWith('codex-') || r.path.startsWith('codex-thread:') || r.path.startsWith('codex-native-thread:'));
      const usage: NativeUsage = { input: own.reduce((n, r) => n + r.input, 0), output: own.reduce((n, r) => n + r.output, 0), since, weekReset: w?.resets ?? null, accountUsed: w?.used ?? null, observed: limits.at === 0 ? null : limits.at, stopAt: d.config().nativeCodex.stopAt, stopped: stopped() !== null, enabled: true };
      return Promise.resolve(usage);
    },
  };
};

/** Root boot registers its one guard before any repo can admit a native turn. */
export const registeredNativeLogin = (d: Deps): NativeControl => {
  const control = nativeLogin(d);
  useNativeControl(control);
  return control;
};
