// Your own Codex in a room (rooms P1b, task row 5): what it is started with, what it reads, and how its title reads.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { slowTail } from '../harness/speed-fixture.js';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { approvalFor, codexRoom, lastTurn, roomArgs, sessionFile, ROOM_TITLES, writeInstructions } from './codex-room.js';
import { untrusted } from '../providers/codex-sealed.js';
import { rawSpawn, tempDir } from './fixture.js';
import { isObject } from '../core/schema.js';
import { NO_PLAN_SEEN, openaiMasks } from './openai-plan.js';
import { callThrough } from './mask-fixture.js';
import { codexAdapterFor } from './codex.js';
import * as bins from '../providers/cli-bins.js';
import * as catalogs from './codex-room-catalog.js';
import * as terminal from './room-terminal.js';

afterEach(() => { vi.restoreAllMocks(); });

const room = { projects: { '/w': { trust_level: 'untrusted' } }, trust: { '/h/hooks.json:stop:0:0': { trusted_hash: 'sha256:ab' } }, version: '0.157.1', session: '', resume: false, approval: 'on-request' };

describe('a Codex room’s checked model catalog', () => {
  const modelCatalog = '{"models":[{"slug":"gpt-6.1-sol","supports_reasoning_effort_updates":false}]}';
  const selectedCli = () => {
    vi.spyOn(bins, 'pickedBin').mockReturnValue('/chosen/codex');
    vi.spyOn(bins, 'cliVersion').mockResolvedValue({ ok: true, value: '0.166.0' });
    return codexRoom(codexAdapterFor(null).capability);
  };

  it('checks the exact selected CLI and carries its catalog with the ready result', async () => {
    const door = selectedCli();
    const read = vi.spyOn(catalogs, 'readRoomCatalog').mockResolvedValue({ ok: true, value: modelCatalog });
    expect(await door.ready()).toMatchObject({ ok: true, value: { file: '/chosen/codex', modelCatalog } });
    expect(read).toHaveBeenCalledExactlyOnceWith('/chosen/codex');
  });

  it('refuses opening if the CLI’s catalog check failed', async () => {
    const door = selectedCli();
    vi.spyOn(catalogs, 'readRoomCatalog').mockResolvedValue({ ok: false, error: 'catalog unavailable' });
    expect(await door.ready()).toEqual({ ok: false, error: 'catalog unavailable' });
  });

  it.each(['new', 'resume', 'retune'] as const)('loads the catalog at process start and preserves the %s session’s chosen model, effort and permission', async (state) => {
    const [home, cwd] = [await tempDir(), await tempDir()];
    writeFileSync(join(home, 'config.toml'), 'approval_policy = "never"\nmodel_catalog_json = "/old/catalog"\n');
    const capability = codexAdapterFor(null).capability;
    const launch = vi.spyOn(terminal, 'roomTerminal').mockReturnValue({ id: 'test-room', capability, send: () => { throw new Error('no model calls in this test'); }, interrupt: () => Promise.resolve(), close: () => Promise.resolve() });
    const resumed = state !== 'new';
    const session = 'saved-session';
    if (resumed) {
      const day = join(home, 'sessions', '2026', '11', '12');
      mkdirSync(day, { recursive: true });
      writeFileSync(join(day, `rollout-${session}.jsonl`), JSON.stringify({ type: 'turn_context', payload: { model: 'previous-model', effort: 'medium' } }));
    }
    // The PATH's link may lead through your own Codex home, which the jail closes: the room starts what it names.
    const door = codexRoom(capability), program = join(realpathSync(cwd), 'codex-program'), linked = join(cwd, 'codex');
    writeFileSync(program, '');
    symlinkSync(program, linked);
    const worker = door.open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), vendorHome: home, model: 'chosen-model' }, { cli: { file: linked, version: '0.166.0', note: '', modelCatalog }, session, resume: resumed, ...(state === 'retune' ? { retune: true } : {}), effort: 'high', token: null, told: () => undefined });
    expect(launch.mock.calls[0]?.[0].file).toBe(program);
    const args = launch.mock.calls[0]?.[0].args ?? [];
    expect(args).toContain(`model_catalog_json=${JSON.stringify(catalogs.roomCatalogFile(home))}`);
    expect(args).toContain(state === 'resume' ? 'previous-model' : 'chosen-model');
    expect(args).toContain(state === 'resume' ? 'model_reasoning_effort="medium"' : 'model_reasoning_effort="high"');
    expect(args).not.toContain('--ask-for-approval');
    expect(args.includes('resume')).toBe(resumed);
    expect(readFileSync(catalogs.roomCatalogFile(home), 'utf8')).toBe(modelCatalog);
    await worker.close();
  });

  it('does not start an unchecked room from an old ready result', async () => {
    const cwd = await tempDir();
    const launch = vi.spyOn(terminal, 'roomTerminal');
    expect(() => codexRoom(codexAdapterFor(null).capability).open(rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), { cli: { file: '/chosen/codex', version: '0.166.0', note: '' }, session: '', resume: false, token: null, told: () => undefined })).toThrow('Reopen the agent tab');
    expect(launch).not.toHaveBeenCalled();
  });
});

describe('a Codex room’s command line', () => {
  it('starts a session of its own with its sandbox off, its history in Briefy’s scrollback, and nothing leaving the room', () => {
    const args = roomArgs(room);
    expect(args).toEqual(expect.arrayContaining(['--sandbox', 'danger-full-access', '--ask-for-approval', 'on-request', '--no-alt-screen', '--no-daemon', 'check_for_update_on_startup=false', 'tui.auto_recap=false']));
    expect(args.join(' ')).not.toMatch(/--dangerously|resume|--model/u);
  });

  it('names the worktree untrusted and trusts its own hooks on the command line, as one line of TOML each', () => {
    const args = roomArgs(room);
    expect(args).toContain('projects={"/w" = {"trust_level" = "untrusted"}}');
    expect(args).toContain('hooks={"state" = {"/h/hooks.json:stop:0:0" = {"trusted_hash" = "sha256:ab"}}}');
  });

  it('asks for no shared daemon from a version that has none', () => {
    expect(roomArgs({ ...room, version: '0.154.0' })).not.toContain('--no-daemon');
    expect(roomArgs({ ...room, version: '0.156.0' })).toContain('--no-daemon');
  });

  it('takes its own session up again, and leaves your own approval policy standing', () => {
    const args = roomArgs({ ...room, session: 'abc', resume: true, approval: null });
    expect([args[0], args.at(-1)]).toEqual(['resume', 'abc']);
    expect(args).not.toContain('--ask-for-approval');
  });

  it('starts a session on the model and effort it is handed, the way the vendor’s SDK passes them, a resumed one too', () => {
    const chosen = { ...room, model: 'm-1', effort: 'high', first: 'go' };
    expect(roomArgs(chosen).slice(-6)).toEqual(['--model', 'm-1', '-c', 'model_reasoning_effort="high"', '--', 'go']);
    expect(roomArgs({ ...room, session: 'abc', resume: true }).join(' ')).not.toMatch(/--model|model_reasoning_effort/u);
    expect(roomArgs({ ...room, model: 'm-1', effort: 'low', session: 'abc', resume: true }).slice(-5)).toEqual(['--model', 'm-1', '-c', 'model_reasoning_effort="low"', 'abc']);
  });
});

describe('the session a room takes up again', () => {
  it('is one Codex wrote into the room’s home — never the id the room held before Codex named one', async () => {
    const home = await tempDir();
    const day = join(home, 'sessions', '2026', '09', '27');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, 'rollout-2026-09-27T10-48-52-01a0e14d-43d4-7eb1-bc1d-eac612a00ee9.jsonl'), '');
    expect(sessionFile(home, '01a0e14d-43d4-7eb1-bc1d-eac612a00ee9')).toBe(join(day, 'rollout-2026-09-27T10-48-52-01a0e14d-43d4-7eb1-bc1d-eac612a00ee9.jsonl'));
    expect(sessionFile(home, '6f1c2a8e-9b1d-4c1e-8d2a-3b4c5d6e7f80')).toBeUndefined();
    expect(sessionFile(home, '')).toBeUndefined();
    expect(sessionFile(await tempDir(), '01a0e14d-43d4-7eb1-bc1d-eac612a00ee9')).toBeUndefined();
  });

  it('is taken up on the model and effort of its last turn, and on nothing where its rollout names none', async () => {
    const file = join(await tempDir(), 'rollout.jsonl');
    const turn = (model: string, effort: string | null): string => JSON.stringify({ type: 'turn_context', payload: { cwd: '/w', model, effort } });
    writeFileSync(file, [turn('gpt-5.6-luna', 'low'), '{"type":"response_item","payload":{}}', turn('gpt-5.6-sol', 'high'), '{"type":"event_msg"}', ''].join('\n'));
    expect(lastTurn(file)).toEqual({ model: 'gpt-5.6-sol', effort: 'high' });
    writeFileSync(file, `${turn('gpt-5.6-sol', null)}\n`);
    expect(lastTurn(file)).toEqual({ model: 'gpt-5.6-sol', effort: undefined });
    writeFileSync(file, '{"type":"session_meta"}\n');
    expect(lastTurn(file)).toEqual({});
  });

  it('is read past lines that hold no record to the same turn, and a tail of them in time (row 41)', async () => {
    // Each was handed to the parser and its throw caught: a tail of blank lines held the loop for seconds.
    const file = join(await tempDir(), 'rollout.jsonl');
    writeFileSync(file, [JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-5.6-luna', effort: 'low' } }), '', '  ', 'x', '{', ''].join('\n'));
    expect(lastTurn(file)).toEqual({ model: 'gpt-5.6-luna', effort: 'low' });
    // Up to the 256 KiB tail a resume reads.
    expect(slowTail(file, lastTurn)).toEqual([]);
  }, 300_000);
});

describe('your approval policy in a room', () => {
  it('stands where your config names one at its top', async () => {
    const home = await tempDir();
    writeFileSync(join(home, 'config.toml'), 'model = "x"\napproval_policy = "never"\n\n[tui]\nanimations = false\n');
    expect(approvalFor(home)).toBeNull();
  });

  it('is the one a trusted folder gets where it names none — or names one only inside a table', async () => {
    const home = await tempDir();
    expect(approvalFor(home)).toBe('on-request');
    writeFileSync(join(home, 'config.toml'), '[profiles.fast]\napproval_policy = "never"\n');
    expect(approvalFor(home)).toBe('on-request');
  });
});

describe('a room’s instructions', () => {
  it('are yours, then the repo’s, its override first', async () => {
    const [home, cwd, own] = [await tempDir(), await tempDir(), await tempDir()];
    writeFileSync(join(own, 'AGENTS.md'), 'mine');
    writeFileSync(join(cwd, 'AGENTS.md'), 'the repo’s');
    writeInstructions(home, cwd, own);
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe(`mine\n\nthe repo’s\n\n${ROOM_BROWSER_NOTE}`);
    writeFileSync(join(cwd, 'AGENTS.override.md'), 'overridden');
    writeInstructions(home, cwd, own);
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe(`mine\n\noverridden\n\n${ROOM_BROWSER_NOTE}`);
  });

  it('are Briefy’s browser alone when neither is there', async () => {
    const [home, cwd, own] = [await tempDir(), await tempDir(), await tempDir()];
    writeFileSync(join(home, 'AGENTS.md'), 'stale');
    writeInstructions(home, cwd, own);
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe(ROOM_BROWSER_NOTE);
  });
});

describe('the worktree a room names untrusted', () => {
  it('is named as given and as the kernel resolves it', async () => {
    const base = await tempDir();
    const real = join(base, 'real');
    mkdirSync(real);
    symlinkSync(real, join(base, 'link'));
    expect(Object.keys(untrusted(join(base, 'link')))).toEqual([join(base, 'link'), realpathSync(real)]);
  });
});

describe('a Codex room’s title', () => {
  const read = (title: string): string => (ROOM_TITLES.blocked?.test(title) === true ? 'needs you' : ROOM_TITLES.working.test(title) ? 'working' : ROOM_TITLES.idle.test(title) ? 'idle' : 'nothing');

  it('reads a spinner as working, Action Required as waiting for you, and the names alone as at rest', () => {
    expect(['⠋ repo', '● ⠙ fix the build | repo', '⠏'].map(read)).toEqual(['working', 'working', 'working']);
    expect(['[ ! ] Action Required | repo', '[ . ] Action Required', '● [ ! ] Action Required'].map(read)).toEqual(['needs you', 'needs you', 'needs you']);
    expect(['repo', 'fix the build | repo', ''].map(read)).toEqual(['idle', 'idle', 'nothing']);
  });
});

// Task row 113: the owner's Codex agent printed "403 Forbidden: Unknown error" — Briefy's door had no token for it and
// said nothing. It says why now, and the room reads those words as signed out, so the bar offers the OK.
describe('a Codex with no token behind it', () => {
  it('is told why by Briefy’s door, in words its room reads as signed out wherever Codex wraps them', async () => {
    await openaiMasks.ready();
    const m = openaiMasks.mask(() => Promise.resolve(null), { who: 'w-no-plan', source: 'a test' });
    if (m === null) throw new Error('the forwarder is not listening');
    const parsed: unknown = JSON.parse((await callThrough(m, m.placeholder, '/v1/responses')).body);
    m.forget();
    const words = isObject(parsed) && isObject(parsed['error']) && typeof parsed['error']['message'] === 'string' ? parsed['error']['message'] : '';
    expect(words).toBe('Briefy: Codex runs here on your ChatGPT plan, not on its own login: it needs your OK once (/chatgpt sign in) or an OpenAI key (/key openai)');
    // As Codex draws it — its error line, wrapped at a narrow pane's width.
    const drawn = `■ unexpected status 403 Forbidden: ${words}, url: ${m.url}/v1/responses`.replace(/(.{1,30})(?:\s|$)/gu, '$1\n');
    expect(drawn.split('\n').length).toBeGreaterThan(5);
    expect(NO_PLAN_SEEN.test(drawn)).toBe(true);
  });
});
