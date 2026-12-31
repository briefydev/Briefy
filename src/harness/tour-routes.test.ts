// The welcome card's line about the folder (task row 104): it promised the git offer in the home folder, and the first
// task there was refused — the card says what the offer itself would say, from the one rule both read.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { refusedPlace, STARTS_HERE } from '../core/refuse-init.js';
import { err, ok } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { tourOffered } from '../core/rpc.js';
import { KEYS } from '../providers/keys.js';
import { CHAT_UNCHOSEN } from '../providers/logins.js';
import * as jailBackend from '../workers/jail-backend.js';
import type { Front } from './front.js';
import { TOUR_METHODS, tourRoutes } from './tour-routes.js';
import { modelSaid, type RoleRow } from './roles.js';
import type { ReviewMode } from './review.js';

/** What the card reads of the machine: the chat's list, and whether the plan login that runs tasks is signed in. */
type Row = ReturnType<Front['list']>[number];
type Machine = { readonly fronts?: readonly Row[]; readonly sessionLogin?: boolean; readonly repo?: string; readonly roles?: readonly RoleRow[]; readonly review?: ReviewMode };

/** The real first-run route table, with stand-ins for the dry run and saved configuration. */
const routesAt = (folder: string, m: Machine = {}): ReturnType<typeof tourRoutes> => {
  const bare = { repo: m.repo ?? '', folder, front: { list: () => m.fronts ?? [] }, auth: { sessionLogin: m.sessionLogin ?? false }, tasks: { roles: () => m.roles ?? [], reviewMode: () => m.review ?? 'on' } };
  const dryRun = { start: () => Promise.resolve(err('not in this test')), end: () => Promise.resolve() };
  return tourRoutes({ dryRun, config: () => DEFAULT_CONFIG, save: () => Promise.resolve(), store: { tasks: () => ok([]) }, of: () => bare });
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
    expect(STARTS_HERE).toBe('no project here yet — say what to make (drop files in too) and Briefy starts one in your Briefy folder');
    const synced = join(homedir(), 'Dropbox', 'notes');
    expect(await found(synced)).toContain(refusedPlace(synced, homedir()));
    expect(await found(join(homedir(), 'code', 'snake'))).toContain('not a git repo yet — your first task makes it one');
  });
});

/** The card's no-chat line: its own short words, as the whole card fits an 80x24 pane (`tour-routes.ts`). */
const NO_CHAT_YET = 'no chat model yet — `briefy doctor` says the ways to add one; the dry run needs none';

// The post-task note about checks runs many rows; on the card it pushed the greeting off the top of an 80x24 pane.
describe('the welcome card’s line about checks', () => {
  it('says no checks are declared yet, in short, and how to declare them', async () => {
    const said = await found(join(homedir(), 'code', 'snake'), { repo: 'snake' });
    expect(said[2]).toBe('no checks declared — /checks ci adds them if you want them');
  });
});

describe('the welcome card’s line about the sandbox', () => {
  afterEach(() => { holdSettings({}); vi.restoreAllMocks(); });
  it('leaves out the user’s own work, but where they keep that in the sandbox too', async () => {
    vi.spyOn(jailBackend, 'detectJailBackend').mockReturnValue(ok('bwrap'));
    const line = async (): Promise<string | undefined> => (await found(join(homedir(), 'code', 'snake'), { repo: 'snake' }))[1], unset = await line();
    holdSettings({ '': { ownWork: 'sandbox' } });
    expect([unset, await line()]).toEqual(['sandbox: bwrap, for all work but the chat’s own', 'sandbox: bwrap']);
  });
});

// First-run walk, 2026-11-16: the card read only the chat's list, so a machine signed in to its coding CLI and nothing
// else was told `no model signed in yet` and to run the sign-in it had already done.
describe('the welcome card’s line about the model', () => {
  const here = join(homedir(), 'code', 'snake');
  const cli: Row = { id: 'acp:cursor', model: 'default', mark: '◇', short: 'Cursor · installed CLI', quota: 'plan', priced: false, selected: false };

  // Own calls on, the default since 2026-11-16: the chat runs only in a CLI ready on its own login, and none is here.
  it('says there is no chat yet, and where the ways on are said, once, where own calls are on and no CLI is ready', async () => {
    const said = await found(here);
    expect(said[0]).toBe(NO_CHAT_YET);
    expect(said.filter((line) => line === NO_CHAT_YET)).toHaveLength(1);
  });

  // Own calls on: that login's installed CLI is a chat row of its own wherever it is found. The card never names the
  // plan-chat switch there, which would change nothing.
  it('says the first line chooses the installed CLI, or why there is no chat, on a plan login with own calls on', async () => {
    expect((await found(here, { sessionLogin: true, fronts: [cli] }))[0]).toBe(CHAT_UNCHOSEN);
    expect((await found(here, { sessionLogin: true }))[0]).toBe(NO_CHAT_YET);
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

/** The card's line about the review, as the daemon offers it beside what is ready. */
const reviewed = async (m: Machine): Promise<string> => {
  const offered = await routesAt(join(homedir(), 'code', 'snake'), m).get('tour.offer')?.({ repo: '' });
  const read = tourOffered.safeParse(offered?.ok === true ? offered.value : null);
  return read.success ? read.data.review : 'unread';
};
const writes = (model: string): RoleRow => ({ role: 'worker', model, by: 'detected default', why: '' });
const reads = (model: string, by: RoleRow['by'] = 'detected default', alone?: true): RoleRow => ({ role: 'reviewer', model, by, why: '', ...(alone === undefined ? {} : { alone }) });

// The welcome card names who reads the work, off the role table every surface reads: the worker's work is what is
// reviewed, and where nothing names a reviewer that answers, the card says nothing rather than guess.
describe('the welcome card’s line about the review', () => {
  it('names the reviewer the table names, says where the user chose it, and says when one model writes and reviews', async () => {
    expect(await reviewed({ roles: [writes('codex:gpt-5.4'), reads('codex:gpt-5.5')] })).toBe(`agents’ work reviewed by ${modelSaid({ model: 'codex:gpt-5.5' })}`);
    expect(await reviewed({ roles: [writes('codex:gpt-5.4'), reads('opencode:model-o', 'chosen for this role')] })).toBe(`agents’ work reviewed by ${modelSaid({ model: 'opencode:model-o' })}, as you chose`);
    // No writer named (every adapter bills a key): which model reviews is decided per task, so none is named.
    expect(await reviewed({ roles: [writes(''), reads('opencode:model-o')] })).toBe('agents’ work reviewed (/role reviewer names the model)');
    // One model on the machine, or the user's own choice of the same model for both: the same words either way.
    expect(await reviewed({ roles: [writes('codex:gpt-5.4'), reads('codex:gpt-5.4')] })).toBe('the same model writes and reviews agents’ work');
    expect(await reviewed({ roles: [writes('codex:gpt-5.4'), reads('codex:gpt-5.4', 'chosen for this role')] })).toBe('the same model writes and reviews agents’ work');
  });

  // An installed CLI on its own default names no model: the gate keeps the review apart per task, so the card neither
  // says the writer reviews itself nor names a reviewer — unless the family has no other model, or the user chose one.
  it('names no reviewer against a writer whose model is unknown, and says one model only where the family has one', async () => {
    expect(await reviewed({ roles: [writes('codex'), reads('codex:gpt-5.5', 'follows the model you chose')] })).toBe('agents’ work reviewed (/role reviewer names the model)');
    expect(await reviewed({ roles: [writes('codex'), reads('codex:gpt-5.4', 'follows the model you chose', true)] })).toBe('the same model writes and reviews agents’ work');
    expect(await reviewed({ roles: [writes('codex'), reads('codex:gpt-5.5', 'chosen for this role')] })).toBe(`agents’ work reviewed by ${modelSaid({ model: 'codex:gpt-5.5' })}, as you chose`);
    // Following the chat's model is not a choice of the reviewer: no "as you chose".
    expect(await reviewed({ roles: [writes('codex:gpt-5.4'), reads('codex:gpt-5.5', 'follows the model you chose')] })).toBe(`agents’ work reviewed by ${modelSaid({ model: 'codex:gpt-5.5' })}`);
  });

  it('says review is off where it is, and nothing where no reviewer answers: none, unnamed, fallen back or signed out', async () => {
    expect(await reviewed({ review: 'off', roles: [writes('codex:gpt-5.4'), reads('codex:gpt-5.5')] })).toBe('review off (/review on)');
    for (const roles of [[], [writes('codex:gpt-5.4'), reads('')], [writes('codex:gpt-5.4'), reads('codex:gpt-5.5', 'fell back')], [writes('codex:gpt-5.4'), reads('codex:gpt-5.5', 'signed out')]]) {
      expect(await reviewed({ roles })).toBe('');
    }
  });
});
