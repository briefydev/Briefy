// The update pill, the daemon's side (the owner, 2026-12-11: "like Ghostty, in the bottom right of the terminal"): where
// this copy's update stands, one word for every client — on `status` when it attaches and on `update.changed` after —
// and what `/update` answers. The steps of an install's own update come from `update-notice.ts`; a release out
// that this copy does not take by itself is read off the config's `update` block; the version the daemon came up on,
// newer than the one that ran before, is said for a minute after it started.
import { newer, notesOf, outOf, type UpdateShown } from '../core/update-check.js';
import { UPDATE_SAID } from '../harness/safe-update.js';
import type { CliNews } from '../providers/cli-news.js';
import type { NoticeDeps } from './update-notice.js';
import { err, ok, type Result } from '../core/result.js';
import { forWord } from '../core/schema.js';

/** The config and this copy's version as the notice takes them, and: */
export type PillDeps = Pick<NoticeDeps, 'config' | 'save' | 'version'> & {
  /** How this copy updates where it does not update itself (`harness/install.ts upgradeWith`). */
  readonly how: () => string;
  /** Said to every client when what the pill shows changed. */
  readonly emit: (shown: UpdateShown | null) => void;
  /** The release asked now (`UpdateNotice.check`): why it did not answer, or ''. `doubted` is told why a newer one may be out. */
  readonly check: (doubted: (why: string) => void) => Promise<string>;
  /** The agent CLIs' updates and the new models (`providers/cli-news.ts`), shown where Briefy has no news of its own. */
  readonly agents?: Pick<CliNews, 'words' | 'updates' | 'look' | 'told' | 'updateAll'>;
  /** Said in the chat: how the agents' updates went, and why a download that `/update` had answered for failed. */
  readonly say?: (text: string) => void;
};

export type UpdatePill = {
  /** What the pill shows now, or null for nothing. */
  readonly shown: () => UpdateShown | null;
  /** An install's own update moved on (`update-notice.ts` phase): downloading, ready, failed — null when it is over. */
  readonly phase: (p: UpdateShown | null) => void;
  /** Said again where the config moved what it shows: a check found a release out. */
  readonly settle: () => void;
  /** `/update`: the release asked now — unless an update is already on its way — and where it stands, in words. */
  readonly answer: () => Promise<string>;
  /** `/update automatic|notify|off` (the settings dialog's Updates row, 2026-12-12): what a new version does, kept
   *  through the daemon's live config, so the check's own write of `update` cannot put it back. */
  readonly choose: (word: string) => Promise<Result<string, string>>;
};

/** Each word, as `update.check` and `update.auto`, and said back. */
const UPDATE_WORDS: Readonly<Record<string, { readonly check: boolean; readonly auto?: boolean; readonly said: string }>> = {
  automatic: { check: true, auto: true, said: 'updates: automatic · a new version installs itself, and Briefy restarts once agents are between turns' },
  notify: { check: true, auto: false, said: 'updates: notify only · a notice shows when a new version is out · /update installs it' },
  off: { check: false, said: 'updates: off · Briefy never checks · /update still checks when you ask' },
};

/** How long the daemon says the version it came up on: long enough for the window that reloaded onto it to show it,
 *  and no longer (the owner, 2026-12-11: "update should be removed after sometime" — an hour stood too long). */
const UPDATED_FOR_MS = 60_000;

const WORDS: Readonly<Record<UpdateShown['kind'], (u: UpdateShown, current: string) => string>> = {
  out: (u, current) => `Briefy ${u.version} is available · you have ${current} · update with ${u.how} · what’s new: ${notesOf(u.version)}`,
  getting: (u) => `Downloading Briefy ${u.version}${u.how === '' ? '' : ` · ${u.how}`} · ${UPDATE_SAID}`,
  restart: (u) => `Briefy ${u.version} is installed · ${UPDATE_SAID} · what’s new: ${notesOf(u.version)}`,
  updated: (u) => `Updated to ${u.version} · what’s new: ${notesOf(u.version)}`,
  agents: (u) => u.version,
  failed: (u) => `Updating to ${u.version} failed: ${u.how} · /update tries again`,
};

const AGENTS = 'agents';

let running: UpdatePill | null = null;

/** The daemon's pill, for the answers that read it — `status`, `/update` — or null where no daemon started one. */
export const updatePill = (): UpdatePill | null => running;

export const startUpdatePill = (d: PillDeps): UpdatePill => {
  let live: UpdateShown | null = null;
  let updating = false;
  const agents = (): UpdateShown | null => {
    const words = updating ? 'Updating agents' : (d.agents?.words() ?? null);
    if (words === null || !d.config().update.check) return null;
    // Updates go first: listing would mark them as said, and what else is counted stays for the next press.
    const installs = updating || (d.agents?.updates() ?? 0) > 0;
    return { kind: 'agents', version: words, how: installs ? `/update ${AGENTS}` : '/update' };
  };
  const own = (): UpdateShown | null => live ?? outOf(d.config().update, d.version(), d.how());
  const shown = (): UpdateShown | null => own() ?? agents();
  let said = JSON.stringify(shown());
  const settle = (): void => {
    const now = shown();
    if (JSON.stringify(now) === said) return;
    said = JSON.stringify(now);
    d.emit(now);
  };
  /** `/update` waits for the release's answer, never for the download: it is answered as one begins. */
  let begun: (() => void) | null = null;
  let answeredFor = '';
  const phase = (p: UpdateShown | null): void => {
    live = p;
    settle();
    if (p?.kind === 'getting') {
      begun?.();
      return;
    }
    if (p?.kind === 'failed' && answeredFor === p.version) d.say?.(WORDS.failed(p, ''));
    answeredFor = '';
  };
  const current = d.version();
  const ran = d.config().update.ran;
  if (current !== null && ran !== current) {
    void d.save({ update: { ...d.config().update, ran: current } });
    if (ran !== '' && newer(current, ran)) {
      phase({ kind: 'updated', version: current, how: '' });
      setTimeout(() => { if (live?.kind === 'updated') phase(null); }, UPDATED_FOR_MS).unref();
    }
  }
  /** The release asked: why it did not answer, or '' — as soon as a download of it begins. */
  let doubt = '';
  const asked = (): Promise<string> => {
    const started = new Promise<string>((done) => { begun = () => { done(''); }; });
    return Promise.race([d.check((why) => { doubt = why; }), started]);
  };
  const inWords = (u: UpdateShown, version: string): string => {
    if (u.kind === 'getting') answeredFor = u.version;
    return forWord(WORDS, u.kind, WORDS.agents)(u, version);
  };
  const beside = (said: string): string => (doubt === '' ? said : `${said} · ${doubt}`);
  const currentSaid = (version: string): string => (doubt === '' ? `briefy ${version} is the latest · what's new: ${notesOf(version)}` : beside(`briefy ${version}: no newer version found`));
  const ownAnswer = async (): Promise<string> => {
    const version = d.version();
    if (version === null) return `this copy has no version to compare: it updates with ${d.how()}`;
    doubt = '';
    const busy = live?.kind === 'getting' || live?.kind === 'restart';
    const miss = busy || !d.config().update.check ? '' : await asked();
    settle();
    const now = own();
    if (now !== null) return beside(inWords(now, version));
    if (!d.config().update.check) return `briefy ${version} · update checks are off (update.check in the config)`;
    return miss === '' ? currentSaid(version) : `briefy ${version} · the release did not answer: ${miss}`;
  };
  /** Briefy's own, then what is new for the agents: each said once, and the pill is gone after. */
  const answer = async (): Promise<string> => {
    const [said] = await Promise.all([ownAnswer(), d.config().update.check ? d.agents?.look() : undefined]);
    return [said, (await d.agents?.told()) ?? ''].filter((line) => line !== '').join('\n');
  };
  /** `/update agents`: each CLI's own update command, run behind the answer, and how it went said when it is done. */
  const updateAgents = (): string => {
    if (d.agents === undefined || updating) return updating ? 'the agents are updating already' : 'no agent can be updated from here';
    updating = true;
    settle();
    void d.agents.updateAll().catch((e: unknown) => `the agents were not updated: ${e instanceof Error ? e.message : String(e)}`).then((how) => {
      updating = false;
      settle();
      d.say?.(how);
    });
    return 'updating the agents · you can go on working';
  };
  const choose = async (word: string): Promise<Result<string, string>> => {
    if (word === AGENTS) return ok(updateAgents());
    const w = UPDATE_WORDS[word];
    if (w === undefined) return err(`usage: /update ${[...Object.keys(UPDATE_WORDS), AGENTS].join('|')}`);
    await d.save({ update: { ...d.config().update, check: w.check, ...(w.auto === undefined ? {} : { auto: w.auto }) } });
    settle();
    return ok(w.said);
  };
  running = { shown, phase, settle, answer, choose };
  return running;
};
