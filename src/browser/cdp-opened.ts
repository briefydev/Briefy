// What a tab of the daemon's own Chrome leads to (2026-09-24, "anything a human can do") — the same two facts the
// extension says (`extension/opened.ts`): a page target one of our tabs opened — a link to a new tab, a sign-in
// popup — adopted as a tab of ours and said on its opener, so the hands can follow it (`follow.ts`); and a file a
// page saves, allowed into the Downloads folder, said as it starts and where it went once it is done.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { isRecord, text, type Cdp } from './cdp.js';
import type { CdpTab } from './cdp-tab.js';
import type { Fact } from './protocol.js';

/** Where a page's download goes: the person's own Downloads folder, as their browser would put it. */
const DOWNLOADS = join(homedir(), 'Downloads');

type Deps = {
  readonly cdp: Cdp;
  readonly tabs: () => ReadonlyMap<number, CdpTab>;
  /** The target adopted as a tab of ours: its number at once, the attach under way. */
  readonly adopt: (targetId: string) => number;
  readonly pushed: (tabId: number, fact: Fact) => void;
  /** Every file being saved now, whoever's page began it, and told when one ended. */
  readonly saving: Set<string>;
  readonly saved: () => void;
};

const tabOfTarget = (d: Deps, targetId: string): number | null => [...d.tabs()].find(([, t]) => t.targetId === targetId)?.[0] ?? null;
const tabOfFrame = (d: Deps, frameId: string): number | null => [...d.tabs()].find(([, t]) => t.frameId() === frameId)?.[0] ?? null;

/** How long after a tab said it opens a window the new target is taken as that window: a link's tab is up in ms. */
const OPEN_MS = 3000;
const tabOfSession = (d: Deps, session: string | undefined): number | null => [...d.tabs()].find(([, t]) => t.sessionId === session)?.[0] ?? null;

/** A page target, adopted when a tab of ours opened it: by its opener, or — a link opens with no opener since
 *  `noopener` is the default — by the tab that said `Page.windowOpen` a moment before. */
const opened = (d: Deps, info: Record<string, unknown>, asked: { readonly tabId: number; readonly at: number }[]): void => {
  if (info['type'] !== 'page') return;
  const recent = asked.findIndex((a) => Date.now() - a.at <= OPEN_MS);
  const from = tabOfTarget(d, text(info['openerId'])) ?? (recent === -1 ? null : (asked.splice(recent, 1)[0]?.tabId ?? null));
  if (from === null) return;
  d.pushed(from, { kind: 'opened', data: { tabId: d.adopt(text(info['targetId'])), url: text(info['url']) } });
};

type Going = Map<string, { readonly tabId: number; readonly url: string; readonly name: string }>;

/** The files being saved, kept as the browser says them. */
const kept = (d: Deps, method: string, p: Record<string, unknown>): void => {
  if (method === 'Browser.downloadWillBegin') d.saving.add(text(p['guid']));
  if (method === 'Browser.downloadProgress' && p['state'] !== 'inProgress' && d.saving.delete(text(p['guid']))) d.saved();
};
/** A download under way, said on the tab whose frame began it. */
const began = (d: Deps, going: Going, p: Record<string, unknown>): void => {
  const tabId = tabOfFrame(d, text(p['frameId']));
  if (tabId === null) return;
  const at = { tabId, url: text(p['url']), name: text(p['suggestedFilename']) };
  going.set(text(p['guid']), at);
  d.pushed(tabId, { kind: 'download', data: { url: at.url, name: at.name, state: 'started' } });
};
/** A download ended: done, with where it went, or failed. */
const ended = (d: Deps, going: Going, p: Record<string, unknown>): void => {
  const at = going.get(text(p['guid']));
  if (at === undefined || p['state'] === 'inProgress') return;
  going.delete(text(p['guid']));
  const done = p['state'] === 'completed';
  d.pushed(at.tabId, { kind: 'download', data: { url: at.url, name: at.name, state: done ? 'done' : 'failed', ...(done ? { path: join(DOWNLOADS, at.name) } : {}) } });
};

/** Has the browser save what a page downloads, and say so: '' once it will, else why not. Asked with a page open and before
 *  it goes anywhere: Chrome answers on its pipe before its profile is loaded, and refuses this until it is. */
export const allowDownloads = async (cdp: Cdp): Promise<string> => {
  const allowed = await tryCatch(() => cdp.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true }));
  return allowed.ok ? '' : allowed.error.message;
};

export const watchOpened = (d: Deps): (() => void) => {
  const going: Going = new Map();
  const asked: { readonly tabId: number; readonly at: number }[] = [];
  return d.cdp.on((method, p, session) => {
    const opener = method === 'Page.windowOpen' ? tabOfSession(d, session) : null;
    if (opener !== null) asked.push({ tabId: opener, at: Date.now() });
    if (method === 'Target.targetCreated' && isRecord(p['targetInfo'])) opened(d, p['targetInfo'], asked);
    if (method === 'Browser.downloadWillBegin') began(d, going, p);
    if (method === 'Browser.downloadProgress') ended(d, going, p);
    kept(d, method, p);
  });
};
