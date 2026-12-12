// **No restart** (task row 109; the owner: "is restarting not included in B ?"): on a daemon's own logins, a key kept while it
// runs is chat rows and a worker for the next task at once; switched off, its rows and worker are gone; switched on, they
// are back. One boot throughout.
import { afterEach, describe, expect, vi } from 'vitest';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { KEYS, keysChanged, useKeyRing, type KeyVendor } from '../providers/keys.js';
import { planInstallation } from '../providers/cli-bins.js';
import { mustBoot } from '../evals/scripted.js';
import { tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';

const [FIRST] = KEYS;
if (FIRST === undefined) throw new Error('a vendor takes a key');
const KEY = 'sk-ant-api03-kept-while-it-runs-0123456789';
const sealed = new Map<string, string>();
let off: readonly KeyVendor[] = [];
const vendorEnv = process.env[FIRST.env];

afterEach(() => {
  vi.restoreAllMocks();
  useKeyRing(null);
  sealed.clear();
  off = [];
  process.env[FIRST.env] = vendorEnv ?? '';
});

describe('a key given while the daemon runs', () => {
  onHost('reaches the chat and the next task at once, and switched off and on takes its rows and worker with it', async () => {
    process.env[FIRST.env] = '';
    useKeyRing({ sealed: (door) => sealed.get(door) ?? null, off: (vendor) => off.includes(vendor), plan: () => false });
    // No coding CLI installed, whatever the machine running the test has: the key is the only thing to run on.
    vi.spyOn(planInstallation, 'binary').mockReturnValue(null);
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', workers: 'cold', preferred: null, auth: { ...NOTHING_SIGNED_IN, live: true } });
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

      sealed.set(FIRST.door, KEY);
      keysChanged();
      expect(onKey().length).toBeGreaterThan(0);
      // Beside the installed CLIs a key moves the chat only where your own word puts it (`front-refit.ts exactFit`).
      const picked = onKey()[0] ?? '';
      expect((await b.front.select(picked)).ok).toBe(true);
      expect(b.front.candidate).toBe(picked);
      // Tasks follow the chat onto your key — never before it (task row 125: a key takes no work by itself) — on the vendor's
      // own CLI there first, then Briefy's light worker on the same key (task row 126).
      expect(b.assign?.rank(task).map((p) => p.adapter)).toEqual([FIRST.cli, FIRST.worker]);

      // Switched off, its rows and its worker go at once; with no CLI of that vendor here the chat stays, and its next
      // turn says so. Switched on, both are back, the chat still on your pick.
      off = [FIRST.vendor];
      keysChanged();
      keyless();
      off = [];
      keysChanged();
      expect(onKey()).toContain(picked);
      expect(b.front.candidate).toBe(picked);
      expect(b.assign?.rank(task).map((p) => p.adapter)).toEqual([FIRST.cli, FIRST.worker]);
    } finally {
      await b.stop();
    }
  });
});
