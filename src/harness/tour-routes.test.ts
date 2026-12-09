// The welcome card's line about the folder (task row 104): it promised the git offer in the home folder, and the first
// task there was refused — the card says what the offer itself would say, from the one rule both read.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { refusedPlace, STARTS_HERE } from '../core/refuse-init.js';
import { err, ok } from '../core/result.js';
import { tourOffered } from '../core/rpc.js';
import { KEYS } from '../providers/keys.js';
import { CHAT_UNCHOSEN, NO_INSTALLED_CHAT, PLAN_LOGIN_ONLY } from '../providers/logins.js';
import type { Front } from './front.js';
import { TOUR_METHODS, tourRoutes } from './tour-routes.js';

/** What the card reads of the machine: the chat's list, whether the plan login that runs tasks is signed in, and the
 *  folder's own-calls word (absent: the default, on). */
type Row = ReturnType<Front['list']>[number];
type Machine = { readonly fronts?: readonly Row[]; readonly sessionLogin?: boolean; readonly ownCalls?: 'off' };

/** The real first-run route table, with stand-ins for the dry run and saved configuration. */
const routesAt = (folder: string, m: Machine = {}): ReturnType<typeof tourRoutes> => {
  const bare = { repo: '', folder, front: { list: () => m.fronts ?? [] }, auth: { sessionLogin: m.sessionLogin ?? false } };
  const dryRun = { start: () => Promise.resolve(err('not in this test')), end: () => Promise.resolve() };
  const config = m.ownCalls === undefined ? DEFAULT_CONFIG : { ...DEFAULT_CONFIG, ownCalls: { [folder]: m.ownCalls } };
  return tourRoutes({ dryRun, config: () => config, save: () => Promise.resolve(), store: { tasks: () => ok([]) }, of: () => bare });
};
/** What a first run's card says it found, with the person standing in `folder`, a folder git has never seen. */
const found = async (folder: string, m: Machine = {}): Promise<readonly string[]> => {
  const offered = await routesAt(folder, m).get('tour.offer')?.({ repo: folder });
  const read = tourOffered.safeParse(offered?.ok === true ? offered.value : null);
  return read.success ? read.data.found : [];
};

describe('the welcome card, in a folder git has never seen', () => {
  // F-e59 ledger: e59-01, M13.8 / task row 54. The handler test retains the four
  // original terminal paths; this real table must agree with the declared methods.
  it('e59-01 — exposes every declared first-run method', () => {
    expect([...routesAt(join(homedir(), 'code', 'snake')).keys()]).toEqual([...TOUR_METHODS]);
  });

  // The review of 2026-11-29: a new user in home was told to "open briefy in a project folder" — one they did not have —
  // while the first line asking for work there starts one. The card says what happens now; a synced folder is refused.
  it('says work asked for in home starts a project, a synced folder is refused, and promises the offer anywhere else', async () => {
    expect(await found(homedir())).toContain(STARTS_HERE);
    expect(STARTS_HERE).toBe('no project here yet — say what to make (drop files in too) and Briefy starts one in Movies › Briefy or Briefy');
    const synced = join(homedir(), 'Dropbox', 'notes');
    expect(await found(synced)).toContain(refusedPlace(synced, homedir()));
    expect(await found(join(homedir(), 'code', 'snake'))).toContain('not a git repo yet — your first task offers to make it one');
  });
});

// First-run walk, 2026-11-16: the card read only the chat's list, so a machine signed in to its coding CLI and nothing
// else was told `no model signed in yet` and to run the sign-in it had already done.
describe('the welcome card’s line about the model', () => {
  const here = join(homedir(), 'code', 'snake');
  const cli: Row = { id: 'acp:cursor', model: 'default', mark: '◇', short: 'Cursor · installed CLI', quota: 'plan', priced: false, selected: false };

  it('says nothing is signed in only where nothing is, with own calls said off', async () => {
    expect((await found(here, { ownCalls: 'off' }))[0]).toMatch(/^no model signed in yet — /u);
  });

  // Own calls on, the default since 2026-11-16: the chat runs only in a CLI ready on its own login, and none is here.
  it('says why there is no chat, and the two ways on, once, where own calls are on and no CLI is ready', async () => {
    const said = await found(here);
    expect(said[0]).toBe(NO_INSTALLED_CHAT);
    expect(said.filter((line) => line === NO_INSTALLED_CHAT)).toHaveLength(1);
  });

  // Own calls on: that login's installed CLI is a chat row of its own wherever it is found (the owner, 2026-11-19).
  // The card never names the plan-chat switch there, which would change nothing.
  it('says the first line chooses the installed CLI, or why there is no chat, on a plan login with own calls on', async () => {
    expect((await found(here, { sessionLogin: true, fronts: [cli] }))[0]).toBe(CHAT_UNCHOSEN);
    expect((await found(here, { sessionLogin: true }))[0]).toBe(NO_INSTALLED_CHAT);
  });

  it('says a signed-in plan login runs tasks, and the two ways to a chat, where own calls are off and chat is still off', async () => {
    const first = (await found(here, { sessionLogin: true, ownCalls: 'off' }))[0];
    expect(first).toBe(PLAN_LOGIN_ONLY);
    expect(first).toContain('/settings plan-chat on');
    expect(first).toContain('/key');
    expect(first).not.toContain('no model signed in');
  });

  it('says the first line asks which installed CLI answers where some can and none is chosen', async () => {
    expect((await found(here, { sessionLogin: true, fronts: [cli] }))[0]).toBe('chat: your first line asks which installed CLI answers it');
  });

  // 2026-11-27: a key's models stand beside the CLIs, and where they are all there is, the first line starts on the key.
  it('says the first line asks which of your key’s models answers where they are all that can chat, and asks of a CLI where one can', async () => {
    const onKey: Row = { id: `${KEYS[0]?.family ?? ''}:model-k`, model: 'model-k', mark: '·', short: 'model-k', quota: 'api', priced: true, selected: false };
    expect((await found(here, { fronts: [onKey] }))[0]).toBe('chat: your first line asks which of your models answers it');
    expect((await found(here, { fronts: [cli, onKey] }))[0]).toBe('chat: your first line asks which installed CLI answers it');
  });

  it('names the model that answers where one is chosen', async () => {
    expect((await found(here, { fronts: [{ ...cli, selected: true }] }))[0]).toBe('Cursor · installed CLI via your plan sign-in (/model changes it)');
  });
});

