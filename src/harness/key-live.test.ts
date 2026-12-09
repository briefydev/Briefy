// **No restart** (task row 109; the owner: "is restarting not included in B ?"): on a daemon's own logins, a key kept while it
// runs is chat rows and a worker for the next task at once; switched off, the chat moves to what you can still run and the
// worker is gone; switched on, the chat goes back. One boot throughout.
import { afterEach, describe, expect } from 'vitest';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { KEYS, keysChanged, useKeyRing, type KeyVendor } from '../providers/keys.js';
import { bootWithoutOwnCalls } from './own-calls-fixture.js';
import { onHost } from '../workers/jail-fixture.js';

const [FIRST] = KEYS;
if (FIRST === undefined) throw new Error('a vendor takes a key');
const KEY = 'sk-ant-api03-kept-while-it-runs-0123456789';
const sealed = new Map<string, string>();
let off: readonly KeyVendor[] = [];
const vendorEnv = process.env[FIRST.env];

afterEach(() => {
  useKeyRing(null);
  sealed.clear();
  off = [];
  process.env[FIRST.env] = vendorEnv ?? '';
});

describe('a key given while the daemon runs', () => {
  onHost('reaches the chat and the next task at once, and switched off and on moves the chat with it', async () => {
    process.env[FIRST.env] = '';
    useKeyRing({ sealed: (door) => sealed.get(door) ?? null, off: (vendor) => off.includes(vendor), plan: () => false });
    const b = await bootWithoutOwnCalls({ auth: { ...NOTHING_SIGNED_IN, live: true } });
    try {
      const onKey = (): readonly string[] => b.front.list().map((f) => f.id).filter((id) => id.startsWith(`${FIRST.family}:`));
      const task = { taskId: '1', mode: 'implement' as const, spec: 'tidy the module' };
      /** No row of the key's in the chat's list, and no worker for the next task. */
      const keyless = (): void => {
        expect(onKey()).toEqual([]);
        expect(b.assign?.rank(task)).toEqual([]);
      };
      keyless();
      // Nothing to run on yet: the task says what gives it one, not "no adapter".
      const ran = await b.runner?.run('9', 'tidy the module', 'implement');
      expect(ran?.ok === false ? ran.error : '').toContain('`/key` gives Briefy your API key');

      /** The chat's next move onto a model `to` takes, heard as the front says it (`front-session.ts open`). */
      const moved = (to: (candidate: string) => boolean): Promise<void> =>
        new Promise((resolve) => {
          const stop = b.bus.subscribe((e) => {
            if (e.type !== 'front.selected' || !to(e.candidate)) return;
            stop();
            resolve();
          });
        });

      const onTheKey = moved((c) => c.startsWith(`${FIRST.family}:`));
      sealed.set(FIRST.door, KEY);
      keysChanged();
      expect(onKey().length).toBeGreaterThan(0);
      // A chat with no model at all takes the key's strongest: nothing you picked is moved.
      await onTheKey;
      expect(onKey()).toContain(b.front.candidate);
      // Tasks follow the chat onto your key — never before it (task row 125: a key takes no work by itself) — on the vendor's
      // own CLI there first, then Briefy's light worker on the same key (task row 126).
      expect(b.assign?.rank(task).map((p) => p.adapter)).toEqual([FIRST.cli, FIRST.worker]);
      const picked = b.front.candidate;

      const offTheKey = moved((c) => c !== picked);
      off = [FIRST.vendor];
      keysChanged();
      keyless();
      await offTheKey;
      expect(b.front.candidate).not.toBe(picked);

      const back = moved((c) => c === picked);
      off = [];
      keysChanged();
      await back;
      expect(b.front.candidate).toBe(picked);
    } finally {
      await b.stop();
    }
  });
});
