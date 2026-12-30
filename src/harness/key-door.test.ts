// `/key`'s door (task row 109): a paste is asked for its models before anything is kept, kept sealed only then, switched in the
// config, forgotten — each change told to the ring's readers, each list said on the bus. No restart anywhere.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { createBus, type Stamped } from '../core/events.js';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { catalog, EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import type { Probes } from '../providers/discover.js';
import { goalYes, KEYS, keyNow, onKeysChanged, useKeyRing } from '../providers/keys.js';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { keyDoor, type KeyDoorDeps } from './key-door.js';
import { keySaid } from './key-said.js';
import { NO_CLIENT, UNASKED, WITHDRAWN } from './ask.js';

const [FIRST, SECOND] = KEYS;
if (FIRST === undefined || SECOND === undefined) throw new Error('two vendors take a key');
const GOOD = 'sk-ant-api03-a-good-key-0123456789';
const WRONG = 'sk-ant-api03-a-key-it-refuses-01234';

/** The vendors' doors, stated: the good key lists two models, any other is refused as the vendor refuses one. */
const probes: Probes = {
  pick: () => Promise.resolve(null),
  session: () => Promise.resolve([]),
  codex: () => Promise.resolve(''),
  messagesKey: (key) => (key === GOOD ? Promise.resolve([{ id: 'model-a', maxOutput: null }, { id: 'model-b', maxOutput: null }]) : Promise.reject(Object.assign(new Error('no'), { status: 401 }))),
  responsesKey: () => Promise.reject(new Error('Connection error.')),
};

type Made = { readonly door: ReturnType<typeof keyDoor>; readonly doors: Map<string, string>; readonly said: Stamped[]; readonly config: () => Config };
const made = (o: { readonly probes?: Probes } = {}): Made => {
  const doors = new Map<string, string>();
  const kept = { config: DEFAULT_CONFIG };
  const said: Stamped[] = [];
  const bus = createBus();
  bus.subscribe((e) => said.push(e));
  const deps: KeyDoorDeps = {
    store: { keepDoor: (name, token) => (doors.set(name, token), ok(undefined)), forgetDoor: (name) => ok(doors.delete(name)) },
    config: () => kept.config,
    save: (patch) => Promise.resolve(void Object.assign(kept, { config: { ...kept.config, ...patch } })),
    bus,
    file: join(mkdtempSync(join(tmpdir(), 'key-door-')), 'models.json'),
    log: () => undefined,
    preferred: () => null,
    probes: o.probes ?? probes,
  };
  useKeyRing({ sealed: (door) => doors.get(door) ?? null, off: (vendor) => kept.config.keys[vendor] === 'off', plan: () => false });
  return { door: keyDoor(deps), doors, said, config: () => kept.config };
};

const asking = (answer: string): { readonly ask: () => Promise<string> } => ({ ask: () => Promise.resolve(answer) });

const vendorEnv = process.env[FIRST.env];
afterEach(() => {
  useKeyRing(null);
  setCatalog(EMPTY_CATALOG);
  process.env[FIRST.env] = vendorEnv ?? '';
});

describe('a key pasted on the card', () => {
  it.each(['api03', 'usr'])('checks and stores only the normalized full %s key from a formatted paste', async (kind) => {
    process.env[FIRST.env] = '';
    const full = GOOD.replace('api03-', `${kind}-`) + 'aB_9-'.repeat(20);
    const messagesKey = vi.fn(() => Promise.resolve([{ id: 'model-a', maxOutput: null }, { id: 'model-b', maxOutput: null }]));
    const m = made({ probes: { ...probes, messagesKey } });
    const pasted = `export ${FIRST.env}="${full.slice(0, 20)}\u200b\r\n${full.slice(20)}"`;
    const answer = await keySaid({ keys: m.door, asker: asking(pasted) }, [FIRST.vendor]);
    expect(answer).toContain('kept sealed');
    expect(answer).not.toContain(full);
    expect(messagesKey.mock.calls).toEqual([[full]]);
    expect(m.doors.get(FIRST.door)).toBe(full);
    expect(keyNow(FIRST.vendor)).toBe(full);
  });

  it('refuses subscription tokens and multiple keys before any vendor call, preserving a saved key', async () => {
    const messagesKey = vi.fn(probes.messagesKey);
    const responsesKey = vi.fn(probes.responsesKey);
    const m = made({ probes: { ...probes, messagesKey, responsesKey } });
    m.doors.set(FIRST.door, GOOD);
    for (const pasted of ['sk-ant-oat01-' + 'fake-subscription-token'.repeat(4), `${GOOD}\n${WRONG}`]) {
      const answer = await m.door.keep(FIRST, pasted);
      expect(answer.ok).toBe(false);
      expect(JSON.stringify(answer)).not.toContain(pasted);
      expect(m.doors.get(FIRST.door)).toBe(GOOD);
    }
    expect(messagesKey).not.toHaveBeenCalled();
    expect(responsesKey).not.toHaveBeenCalled();
    expect(m.config()).toEqual(DEFAULT_CONFIG);
    expect(m.said).toEqual([]);
  });

  it.each(['api03', 'usr'])('does not save a normalized %s key that the vendor refuses', async (kind) => {
    const messagesKey = vi.fn(probes.messagesKey);
    const m = made({ probes: { ...probes, messagesKey } });
    const refused = WRONG.replace('api03-', `${kind}-`);
    const answer = await m.door.keep(FIRST, `"${refused}"`);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error).toContain('its vendor refused it');
    expect(messagesKey.mock.calls).toEqual([[refused]]);
    expect(m.doors.size).toBe(0);
  });

  it('does not send the first vendor’s credential to the second vendor', async () => {
    const responsesKey = vi.fn(probes.responsesKey);
    const m = made({ probes: { ...probes, responsesKey } });
    expect((await m.door.keep(SECOND, GOOD)).ok).toBe(false);
    expect(responsesKey).not.toHaveBeenCalled();
    expect(m.doors.size).toBe(0);
  });

  it('is kept only once its vendor lists models for it, and reaches the ring at once', async () => {
    process.env[FIRST.env] = '';
    const m = made();
    const heard: string[] = [];
    const stop = onKeysChanged(() => heard.push('changed'));
    const answer = await keySaid({ keys: m.door, asker: asking(GOOD) }, [FIRST.vendor]);
    stop();
    expect(answer).toContain(`${FIRST.name} kept sealed on this machine — 2 models`);
    expect(m.doors.get(FIRST.door)).toBe(GOOD);
    expect(keyNow(FIRST.vendor)).toBe(GOOD);
    expect(heard.length).toBeGreaterThan(0);
    expect(catalog().families[FIRST.family]).toEqual(['model-a', 'model-b']);
    expect(m.said.some((e) => e.type === 'models.discovered')).toBe(true);
  });

  // Task row 125: once a key works, one question — your answer is the move, and no answer moves nothing.
  it('asks what a working key is for, and moves the chat onto it only when you say', async () => {
    process.env[FIRST.env] = '';
    const answers = (said: readonly string[]): { readonly ask: (text: string) => Promise<string> } => {
      let i = 0;
      return { ask: () => Promise.resolve(said[i++] ?? '') };
    };
    const selected: string[] = [];
    const front = {
      list: () => [
        { id: 'plan:model-b', model: 'model-b', short: 'B', selected: true },
        { id: `${FIRST.family}:model-a`, model: 'model-a', short: 'A', selected: false },
        { id: `${FIRST.family}:model-b`, model: 'model-b', short: 'B', selected: false },
      ],
      select: (id: string) => { selected.push(id); return Promise.resolve(ok(id)); },
    };
    const yes = await keySaid({ keys: made().door, asker: answers([GOOD, 'Briefy’s own work: chat and tasks']), front }, [FIRST.vendor]);
    expect(selected).toEqual([`${FIRST.family}:model-b`]);
    expect(yes).toContain(`Briefy’s work now runs on your ${FIRST.name} · B`);
    const no = await keySaid({ keys: made().door, asker: answers([GOOD, 'Nothing yet — I’ll pick in /model']), front }, [FIRST.vendor]);
    expect(selected).toHaveLength(1);
    expect(no).toContain('nothing moved');
    // Beside the installed CLIs, the chat this repo chose on this key goes back to it as the key lands: nothing is asked,
    // and "nothing moved" is not said over a chat that moved (2026-11-27).
    const asked: string[] = [];
    const back = await keySaid({ keys: made().door, asker: { ask: (text) => { asked.push(text); return Promise.resolve(GOOD); } }, front, chosen: () => `${FIRST.family}:model-a` }, [FIRST.vendor]);
    expect([asked.length, selected.length, back.includes('runs on it again'), back.includes('nothing moved')]).toEqual([1, 1, true, false]);
  });

  it('keeps nothing its vendor refused, and says why in plain words', async () => {
    const m = made();
    const answer = await keySaid({ keys: m.door, asker: asking(WRONG) }, [FIRST.vendor]);
    expect(answer).toContain('not kept — its vendor refused it');
    expect(m.doors.size).toBe(0);
  });

  it('returns a key added from a picker to that picker without changing the chat model', async () => {
    process.env[FIRST.env] = '';
    const m = made();
    const asked: string[] = [];
    const selected: string[] = [];
    const answer = await keySaid({ keys: m.door, asker: { ask: (text) => { asked.push(text); return Promise.resolve(GOOD); } }, front: {
      list: () => [{ id: `${FIRST.family}:model-a`, model: 'model-a', short: 'A', selected: false }],
      select: (id) => { selected.push(id); return Promise.resolve(ok(id)); },
    } }, [FIRST.vendor, 'pick']);
    expect(answer).toContain('kept sealed');
    expect(asked).toHaveLength(1);
    expect(selected).toEqual([]);
    expect(m.doors.get(FIRST.door)).toBe(GOOD);
  });

  it('shows a rejected key on the picker’s card and lets the next paste correct it', async () => {
    const m = made();
    const asked: string[] = [];
    const answer = await keySaid({ keys: m.door, asker: { ask: (text) => {
      asked.push(text);
      return Promise.resolve(asked.length === 1 ? WRONG : GOOD);
    } } }, [FIRST.vendor, 'pick']);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('not kept — its vendor refused it');
    expect(answer).toContain('kept sealed');
    expect(m.doors.get(FIRST.door)).toBe(GOOD);
  });

  it.each([NO_CLIENT, UNASKED, WITHDRAWN])('stops picker setup when the question closes: %s', async (closed) => {
    const m = made();
    let asks = 0;
    const answer = await keySaid({ keys: m.door, asker: { ask: () => {
      asks += 1;
      return Promise.resolve(asks === 1 ? closed : '');
    } } }, [FIRST.vendor, 'pick']);
    expect(answer).toContain('cancelled — nothing changed');
    expect(asks).toBe(1);
    expect(m.doors.size).toBe(0);
  });

  it('keeps nothing that is not one of the vendor\'s keys, and asks the vendor nothing', async () => {
    const m = made();
    expect(await keySaid({ keys: m.door, asker: asking('not a key') }, [FIRST.vendor])).toContain('not one of its keys');
    expect(await keySaid({ keys: m.door, asker: asking('') }, [FIRST.vendor])).toContain('cancelled — nothing changed');
    expect(m.doors.size).toBe(0);
  });

  it('keeps nothing when the vendor cannot be reached', async () => {
    const m = made();
    expect(await keySaid({ keys: m.door, asker: asking('sk-proj-a-key-0123456789abcdef') }, [SECOND.vendor])).toContain('could not be reached');
    expect(m.doors.size).toBe(0);
  });
});

describe('a key switched and forgotten', () => {
  /** A door holding the good key, as a paste leaves it. */
  const holding = async (): Promise<Made> => {
    process.env[FIRST.env] = '';
    const m = made();
    await keySaid({ keys: m.door, asker: asking(GOOD) }, [FIRST.vendor]);
    return m;
  };

  it('off puts its roles back on your plan and keeps it; on brings them back', async () => {
    const m = await holding();
    expect(await keySaid({ keys: m.door, asker: asking('') }, ['off'])).toContain(`${FIRST.name} off — every role on it is back on your plan`);
    expect([m.config().keys[FIRST.vendor], keyNow(FIRST.vendor), m.doors.get(FIRST.door)]).toEqual(['off', null, GOOD]);
    expect(await keySaid({ keys: m.door, asker: asking('') }, [FIRST.vendor, 'on'])).toContain(`${FIRST.name} on`);
    expect([m.config().keys[FIRST.vendor], keyNow(FIRST.vendor)]).toEqual([undefined, GOOD]);
  });

  it('lists a yes to browser goals on a key, and ends it on `ask` or with the key', async () => {
    const m = await holding(), said = (...words: string[]) => keySaid({ keys: m.door, asker: asking('') }, words);
    goalYes.give(FIRST.vendor, GOOD);
    expect(await said()).toContain('browser goals: allowed');
    await said(FIRST.vendor, 'ask');
    expect([await said(), goalYes.given(FIRST.vendor, GOOD)]).toEqual([expect.not.stringContaining('browser goals'), false]);
    goalYes.give(FIRST.vendor, GOOD);
    await said(FIRST.vendor, 'forget');
    expect(goalYes.given(FIRST.vendor, GOOD)).toBe(false);
  });

  it('forget deletes it from this machine', async () => {
    const m = await holding();
    expect(await keySaid({ keys: m.door, asker: asking('') }, [FIRST.vendor, 'forget'])).toContain('forgotten — deleted from this machine');
    expect([m.doors.get(FIRST.door), keyNow(FIRST.vendor)]).toEqual([undefined, null]);
  });

  it('tells every window once for each change, and nothing where none was made', async () => {
    const m = await holding();
    const moves = (): number => m.said.filter((e) => e.type === 'settings.changed').length;
    const says = async (words: readonly string[], moved: number, paste = ''): Promise<void> => {
      const before = moves();
      await keySaid({ keys: m.door, asker: asking(paste) }, words);
      expect(moves() - before, words.join(' ')).toBe(moved);
    };
    expect(moves()).toBe(1);
    await says([], 0);
    await says([FIRST.vendor], 0);
    await says([FIRST.vendor], 0, WRONG);
    await says([FIRST.vendor, 'off'], 1);
    await says([FIRST.vendor, 'off'], 0);
    await says([FIRST.vendor, 'on'], 1);
    await says([FIRST.vendor, 'forget'], 1);
    await says([FIRST.vendor, 'forget'], 0);
    expect(m.said.flatMap((e) => (e.type === 'settings.changed' ? [e.what] : []))).toEqual(['/key', '/key', '/key', '/key']);
    expect(JSON.stringify(m.said)).not.toContain(GOOD);
  });

  it('says each key, and switches none where there is none', async () => {
    process.env[FIRST.env] = '';
    const m = made();
    expect(await keySaid({ keys: m.door, asker: asking('') }, [])).toContain(`${FIRST.name}: none — /key ${FIRST.words[0] ?? ''} opens a hidden box for one`);
    expect(await keySaid({ keys: m.door, asker: asking('') }, ['off'])).toContain('no API key here to switch off');
    expect(await keySaid({ keys: m.door, asker: asking('') }, ['nonsense'])).toContain('usage: /key');
  });
});
