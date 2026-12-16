import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import type { UpdateShown } from '../core/update-check.js';
import type { Updated } from '../harness/self-update.js';
import { updateNotice } from './update-notice.js';

type Rig = { readonly notice: ReturnType<typeof updateNotice>; readonly asked: () => number; readonly cfg: () => Config; readonly installed: string[]; readonly restarts: () => number; readonly logged: string[]; readonly phases: (UpdateShown | null)[] };

const rig = (o: { readonly tag: string | (() => Promise<string>); readonly env?: NodeJS.ProcessEnv; readonly version?: string | null; readonly auto?: boolean; readonly install?: Result<Updated, string>; readonly update?: Partial<Config['update']>; readonly now?: () => number }): Rig => {
  let cfg: Config = { ...DEFAULT_CONFIG, update: { ...DEFAULT_CONFIG.update, auto: o.auto ?? true, ...o.update } };
  let asked = 0;
  let restarts = 0;
  const installed: string[] = [];
  const logged: string[] = [];
  const phases: (UpdateShown | null)[] = [];
  const notice = updateNotice({
    config: () => cfg,
    save: (patch) => {
      cfg = { ...cfg, ...patch };
      return Promise.resolve();
    },
    version: () => (o.version === undefined ? '0.1.0' : o.version),
    latest: async () => {
      asked += 1;
      const tag = typeof o.tag === 'function' ? await o.tag() : o.tag;
      return tag === '' ? err('no answer') : ok({ version: tag.replace(/^v/u, ''), files: {} });
    },
    install: (latest, current, percent) => {
      installed.push(`${current}→${latest.version}`);
      percent(42);
      return Promise.resolve(o.install ?? ok({ current }));
    },
    restart: () => {
      restarts += 1;
    },
    phase: (p) => phases.push(p),
    log: (line) => logged.push(line),
    now: o.now ?? (() => 5000),
    env: o.env ?? {},
  });
  return { notice, asked: () => asked, cfg: () => cfg, installed, restarts: () => restarts, logged, phases };
};

const DAY = 86_400_000;

describe('the update notice (T30)', () => {
  it('asks the release when due, keeps the answer, and asks again at once when told to', async () => {
    const r = rig({ tag: '2.0.0' });
    await r.notice.check();
    expect(r.asked()).toBe(1);
    // e128-ladder: asked once a day, whatever the hour it is looked at.
    let now = 1_000_000;
    const seen: number[] = [];
    const walk = rig({ tag: () => { seen.push(now); return Promise.resolve('v9.9.9'); }, now: () => now });
    for (const day of [0, 1 / DAY, 1, 1 + 1 / DAY, 3, 3 + 1 / DAY, 10, 17]) {
      now = 1_000_000 + Math.round(day * DAY);
      await walk.notice.check();
    }
    expect(seen).toEqual([0, 1, 3, 10, 17].map((day) => 1_000_000 + day * DAY));
    expect(r.cfg().update).toMatchObject({ latest: '2.0.0', checkedAt: 5000 });
    await r.notice.check();
    expect(r.asked()).toBe(1);
    // `/update` asks now, not due or not, and says why a release that did not answer did not.
    expect(await r.notice.check({ now: true })).toBe('');
    expect(r.asked()).toBe(2);
    expect(await rig({ tag: '' }).notice.check({ now: true })).toBe('no answer');
  });

  it('never asks under a test or an eval set, nor with the check off; a rejected page is a miss', async () => {
    for (const env of [{ NODE_ENV: 'test' }, { VITEST: '1' }, { BRIEFY_EVAL_SET: 'ci' }]) {
      const r = rig({ tag: '2.0.0', env });
      await r.notice.check({ now: true });
      expect(r.asked()).toBe(0);
    }
    const none = rig({ tag: '2.0.0', version: null });
    await none.notice.check();
    expect([none.installed, none.phases]).toEqual([[], []]);
    // e128-unchanged: a rejected page is distinct from an error Result.
    for (const o of [{ tag: 'v9.9.9', update: { check: false } }, { tag: () => Promise.reject(new Error('no network')) }, { tag: 'v0.1.0' }]) {
      const r = rig(o);
      expect(await r.notice.check({ now: true })).toBe(o.tag === 'v0.1.0' || o.update?.check === false ? '' : 'the release did not answer');
      expect(r.asked()).toBe(o.update?.check === false ? 0 : 1);
      expect([r.installed, r.phases]).toEqual([[], []]);
    }
  });
});

describe('an install updates itself (2026-10-13)', () => {
  it('brings this copy to a newer release and restarts the daemon at its safe point', async () => {
    const r = rig({ tag: '2.0.0', install: ok({ from: '0.1.0', to: '2.0.0' }) });
    await r.notice.check();
    expect([r.installed, r.restarts()]).toEqual([['0.1.0→2.0.0'], 1]);
    expect(r.phases).toEqual([{ kind: 'getting', version: '2.0.0', how: '' }, { kind: 'getting', version: '2.0.0', how: '42%' }, { kind: 'restart', version: '2.0.0', how: '' }]);
  });

  it('fetches one copy at a time: asked again while one comes, it starts no second', async () => {
    const r = rig({ tag: '2.0.0', install: ok({ from: '0.1.0', to: '2.0.0' }) });
    await Promise.all([r.notice.check({ now: true }), r.notice.check({ now: true })]);
    expect(r.installed).toEqual(['0.1.0→2.0.0']);
  });

  it('restarts nothing where nothing was installed: a checkout, an npm install, this version already', async () => {
    const r = rig({ tag: '2.0.0' });
    await r.notice.check();
    expect([r.installed, r.restarts()]).toEqual([['0.1.0→2.0.0'], 0]);
    expect(r.phases.at(-1)).toBeNull();
    const same = rig({ tag: '0.1.0' });
    await same.notice.check();
    expect(same.installed).toEqual([]);
  });

  it('with auto off, nothing is fetched: the release is only kept for the pill to say it is out', async () => {
    const r = rig({ tag: '2.0.0', auto: false });
    await r.notice.check();
    expect([r.installed, r.restarts(), r.phases, r.cfg().update.latest]).toEqual([[], 0, [], '2.0.0']);
  });

  it('a failed update is logged and said with why, and the daemon stays', async () => {
    const r = rig({ tag: '2.0.0', install: err('the 2.0.0 binary did not download') });
    await r.notice.check();
    expect([r.restarts(), r.logged]).toEqual([0, ['update to 2.0.0: the 2.0.0 binary did not download']]);
    expect(r.phases.at(-1)).toEqual({ kind: 'failed', version: '2.0.0', how: 'the 2.0.0 binary did not download' });
  });
});
