// How a CLI's agents sign in (task row 19, live 2026-09-30; task row 106): its vendor's own way — asked of the CLI or of
// Briefy, never read out of a CLI's store and never copied — or a key you made for its agents.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEYS, useKeyRing } from '../providers/keys.js';
import { asAdapterId, type RoomDoor } from '../workers/adapter.js';
import { roomKey, roomLogins, roomPays, roomRefused, roomSignIn } from './room-login.js';
import type { RoomCliOffer } from './rooms-api.js';

const KEY_LOGIN = { env: 'KEY', asks: 'a key', shape: /^k/u };
const KEYED: RoomDoor = { ready: vi.fn(), open: vi.fn(), login: KEY_LOGIN };
const KEYLESS: RoomDoor = { ready: vi.fn(), open: vi.fn() };
/** A CLI that signs in its vendor's own way (the first CLI's own login; Codex on Briefy's plan), signed in or not. */
const own = ({ signed, ...also }: Partial<RoomDoor> & { readonly signed: boolean }): RoomDoor => ({ ready: vi.fn(), open: vi.fn(), signedIn: () => Promise.resolve(signed), ...also });
const store = (token: string | null): { readonly doorOf: () => string | null } => ({ doorOf: () => token });

describe('a room whose CLI is not signed in its own way', () => {
  it('names the sign-in that lasts, and /drive login where its CLI also takes a key', async () => {
    expect(await roomSignIn({ store: store(null) }, own({ signed: false, login: KEY_LOGIN }), 'codex')).toBe("codex isn't signed in on this machine — sign in once, its vendor's own way, and every agent uses it, or /drive login codex gives its agents a key here");
    expect(await roomSignIn({ store: store(null) }, own({ signed: false }), 'codex')).not.toContain('/drive login');
  });

  // Task row 111: Codex's sign-in is Briefy's OK on your plan; "isn't signed in" was false to someone signed in to Codex.
  it('where its sign-in is Briefy’s OK on a plan: names the plan and the OK, never a login you lack', async () => {
    const onPlan = own({ signed: false, login: KEY_LOGIN, signIn: { command: 'briefy', args: ['login', 'chatgpt'], screen: /Sign in/u, plan: 'your ChatGPT plan' } });
    expect(await roomSignIn({ store: store(null) }, onPlan, 'codex')).toBe('Codex runs here on your ChatGPT plan, not on its own login — + in Briefy asks your OK once, and every agent uses it, or /drive login codex gives its agents a key here');
  });

  it('says nothing where its CLI is signed in, its agents were given a key, or it signs in no way of its own', async () => {
    expect(await roomSignIn({ store: store(null) }, own({ signed: true }), 'codex')).toBe('');
    expect(await roomSignIn({ store: store('k-sealed') }, own({ signed: false, login: KEY_LOGIN }), 'codex')).toBe('');
    expect(await roomSignIn({ store: store(null) }, KEYED, 'copilot')).toBe('');
  });
});

// Task row 26 (Gemini), task row 106 (Copilot, Cursor): a CLI whose own sign-in Briefy never reads runs on a key you made
// for its agents, or is refused, saying how to give one.
describe('a room that runs on a key alone', () => {
  it('is refused with no key, naming /drive login', () => {
    expect(roomRefused({ store: store(null) }, KEYED, 'copilot')).toBe('no copilot key here — /drive login copilot gives its agents one, made for them');
    expect(roomRefused({ store: store(null) }, KEYED, 'gemini')).toBe('no gemini key here — /drive login gemini gives its agents one, made for them');
  });

  it('opens on a key, on a sign-in of its vendor’s own, or where it takes no key at all', () => {
    expect(roomRefused({ store: store('k-sealed') }, KEYED, 'gemini')).toBeNull();
    expect(roomRefused({ store: store(null) }, KEYLESS, 'aider')).toBeNull();
    expect(roomRefused({ store: store(null) }, own({ signed: false, login: KEY_LOGIN }), 'codex')).toBeNull();
  });

  // Task row 108: the `+` form links the page that makes the key under its field; `/drive login`'s card said only the key.
  it('is asked for on a card that names the page that makes one, where its vendor has one', async () => {
    const ask = vi.fn<(text: string) => Promise<string>>(() => Promise.resolve('k-typed'));
    const doors: Readonly<Record<string, RoomDoor>> = { cursor: { ...KEYED, login: { ...KEY_LOGIN, make: 'https://example.com/keys' } }, gemini: KEYED };
    const rooms = roomLogins({ asker: { ask, answer: vi.fn() }, store: { doorOf: () => null, keepDoor: () => ({ ok: true, value: undefined }) } }, (cli) => doors[cli], () => []);
    expect((await rooms.login('cursor')).ok).toBe(true);
    expect((await rooms.login('gemini')).ok).toBe(true);
    expect(ask.mock.calls.map(([text]) => text)).toEqual(['Paste your key\nFrom https://example.com/keys · stays on this machine', 'Paste your key\nstays on this machine']);
  });
});

describe('what pays for a room', () => {
  it('is the key it opens on before any plan of its CLI, and its CLI’s own login where it takes no key', () => {
    const plan = own({ signed: true, login: KEY_LOGIN });
    expect(roomPays(store('k-sealed'), plan, 'codex-native')).toBe('the key you gave its agents');
    expect(roomPays(store(null), plan, 'codex-native')).toBe('your ChatGPT plan');
    expect(roomPays(store('k-left'), KEYLESS, 'codex-native')).toBe('your ChatGPT plan');
    expect(roomPays(store(null), KEYLESS, 'aider')).toBe('');
  });
});

// Sign in on the fly (the owner, 2026-10-05): where a CLI's agents stand on a login, asked before anything opens, so the
// `+` form says it on the CLI's row, and an opening waits on the sign-in it needs instead of stranding you in a room.
describe('where a CLI’s agents stand on a login', () => {
  const SIGN_IN = { command: 'briefy', args: ['login', 'chatgpt'] };
  const doorsWith = ({ codexSigned }: { readonly codexSigned: boolean }): Readonly<Record<string, RoomDoor>> => ({ codex: own({ signed: codexSigned, signIn: { ...SIGN_IN, screen: /Sign in/u }, login: KEY_LOGIN }), gemini: KEYED, copilot: KEYED, aider: KEYLESS });
  const kept: string[] = [];
  const logins = (token: string | null, { codexSigned = false }: { readonly codexSigned?: boolean } = {}) =>
    roomLogins(
      { asker: { ask: vi.fn(), answer: vi.fn() }, store: { doorOf: () => token, keepDoor: (_door, value) => { kept.push(value); return { ok: true, value: undefined }; } } },
      (cli) => doorsWith({ codexSigned })[cli],
      () => Object.keys(doorsWith({ codexSigned })).map((id): RoomCliOffer => ({ id: asAdapterId(id) ?? 'codex', models: [] })),
    );

  it('ready where its CLI is signed in its own way, or its agents were given a key; its sign-in rides along', async () => {
    const ways = await logins(null, { codexSigned: true }).ways();
    expect(ways.find((w) => w.id === 'codex')).toEqual({ id: 'codex', models: [], signIn: SIGN_IN });
    expect((await logins('k-sealed').ways()).find((w) => w.id === 'gemini')?.login).toBeUndefined();
  });

  it('signs in first where its CLI signs in its own way and has not; a key where it runs on one; ready where it takes none', async () => {
    const ways = await logins(null).ways();
    expect(ways.map((w) => `${w.id} ${w.login ?? 'ready'}`)).toEqual(['codex signs-in', 'gemini key', 'copilot key', 'aider ready']);
    expect(ways.find((w) => w.id === 'copilot')?.asks).toBe('a key');
  });

  it('gates an opening: the sign-in it waits on, or nothing where it opens; a key typed in the form is kept first', async () => {
    expect(await logins(null).gate('codex', undefined)).toEqual({ ok: true, value: { login: 'signs-in', signIn: SIGN_IN } });
    expect(await logins(null).gate('gemini', '')).toEqual({ ok: true, value: { login: 'key', asks: 'a key' } });
    expect(await logins(null).gate('gemini', 'not-a-key')).toEqual({ ok: false, error: 'not kept — that is not a token gemini makes' });
    expect(await logins('k-typed').gate('gemini', ' k-typed ')).toEqual({ ok: true, value: null });
    expect(kept).toEqual(['k-typed']);
  });

  it('refuses a paste in its CLI’s own words where its door has them', async () => {
    const amp: RoomDoor = { ...KEYED, login: { ...KEY_LOGIN, refused: 'that is a session token — make an access token' } };
    const gate = roomLogins({ asker: { ask: vi.fn(), answer: vi.fn() }, store: { doorOf: () => null, keepDoor: () => ({ ok: true, value: undefined }) } }, () => amp, () => [{ id: asAdapterId('amp') ?? 'codex', models: [] }]);
    expect(await gate.gate('amp', 'not-a-key')).toEqual({ ok: false, error: 'not kept — that is a session token — make an access token' });
  });

  // A client with no terminal to hand a sign-in to — the phone, `briefy say` (`room-device-login.ts`).
  it('from a client with no terminal: a key is asked on a card, a sign-in with no device grant is said — nothing opens', async () => {
    const opens = vi.fn();
    expect(await logins(null).device('gemini', { login: 'key', asks: 'a key' }, opens)).toEqual({ ok: false, error: 'Gemini runs on a key here — /drive login gemini asks for it on a card, or + in Briefy takes it' });
    expect((await logins(null).device('codex', { login: 'signs-in', signIn: SIGN_IN }, opens)).ok).toBe(false);
    expect(opens).not.toHaveBeenCalled();
  });

  it('carries the plan its sign-in asks your OK for, and names it to a client with no terminal (row 111)', async () => {
    const plan = { ...SIGN_IN, plan: 'your ChatGPT plan' };
    const onPlan = roomLogins({ asker: { ask: vi.fn(), answer: vi.fn() }, store: { doorOf: () => null, keepDoor: () => ({ ok: true, value: undefined }) } }, () => own({ signed: false, signIn: { ...plan, screen: /Sign in/u } }), () => [{ id: 'codex', models: [] }]);
    expect(await onPlan.gate('codex', undefined)).toEqual({ ok: true, value: { login: 'signs-in', signIn: plan } });
    expect(await onPlan.device('codex', { login: 'signs-in', signIn: plan }, vi.fn())).toEqual({ ok: false, error: 'Codex runs here on your ChatGPT plan, not on its own login — + in Briefy on a terminal asks your OK, once, for every agent' });
  });
});

// Task row 109: one API key pasted with `/key`, every room whose CLI reads it under the same variable — still behind a stand-in.
describe('a room on your own API key', () => {
  const [SHARED] = KEYS.filter((k) => k.rooms);
  if (SHARED === undefined) throw new Error('a vendor whose key rooms share');
  const ON_SHARED: RoomDoor = { ready: vi.fn(), open: vi.fn(), login: { env: SHARED.env, asks: 'a key', shape: SHARED.shape } };
  const kept = 'sk-ant-api03-kept-in-briefy-0123456789';
  const before = process.env[SHARED.env];
  afterEach(() => {
    useKeyRing(null);
    process.env[SHARED.env] = before ?? '';
  });

  it('opens on the key Briefy keeps where its agents were given none of their own', () => {
    process.env[SHARED.env] = '';
    useKeyRing({ sealed: (door) => (door === SHARED.door ? kept : null), off: () => false, plan: () => false });
    expect(roomKey(store(null), ON_SHARED, 'aider')).toBe(kept);
    expect(roomKey(store('own-key'), ON_SHARED, 'aider')).toBe('own-key');
    expect([roomPays(store(null), ON_SHARED, 'aider'), roomPays(store('own-key'), ON_SHARED, 'aider')]).toEqual(['your API key', 'the key you gave its agents']);
    expect(roomRefused({ store: store(null) }, ON_SHARED, 'aider')).toBeNull();
  });

  it('is refused again once that key is switched off', () => {
    process.env[SHARED.env] = '';
    useKeyRing({ sealed: (door) => (door === SHARED.door ? kept : null), off: () => true, plan: () => false });
    expect(roomKey(store(null), ON_SHARED, 'aider')).toBeNull();
    expect(roomRefused({ store: store(null) }, ON_SHARED, 'aider')).toContain('no aider key here');
  });

  it('never runs a room on a key its CLI reads for a server of its own', () => {
    useKeyRing({ sealed: () => kept, off: () => false, plan: () => false });
    expect(roomKey(store(null), KEYED, 'qwen')).toBeNull();
  });
});
