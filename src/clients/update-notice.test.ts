import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import type { UpdateShown } from '../core/update-check.js';
import type { Newest } from '../core/latest-release.js';
import type { Updated } from '../harness/self-update.js';
import { updateNotice } from './update-notice.js';

type Rig = { readonly notice: ReturnType<typeof updateNotice>; readonly asked: () => number; readonly cfg: () => Config; readonly installed: string[]; readonly restarts: () => number; readonly logged: string[]; readonly phases: (UpdateShown | null)[] };

const rig = (o: { readonly tag: string | (() => Promise<string>); readonly newest?: Newest; readonly env?: NodeJS.ProcessEnv; readonly version?: string | null; readonly auto?: boolean; readonly install?: Result<Updated, string>; readonly update?: Partial<Config['update']>; readonly now?: () => number }): Rig => {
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
    ...(o.newest === undefined ? {} : { newest: () => Promise.resolve(ok(o.newest ?? { version: '', files: {}, doubt: '' })) }),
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

const HOUR = 3_600_000;

describe('the update notice (T30)', () => {
  it('asks the release at every look, however soon after the last, and keeps the answer', async () => {
    let now = 5000;
    const r = rig({ tag: '2.0.0', now: () => now });
    expect(await r.notice.check()).toBe('');
    now += 1;
    await r.notice.check();
    expect(r.asked()).toBe(2);
    expect(r.cfg().update).toMatchObject({ latest: '2.0.0', checkedAt: 5001 });
    expect(await rig({ tag: '' }).notice.check()).toBe('no answer');
  });

  it('asks where the release is published only for a person, and tells them its doubt before anything is fetched', async () => {
    const told: string[] = [], r = rig({ tag: '2.0.0', newest: { version: '3.0.0', files: {}, doubt: 'one may be out' } });
    await r.notice.check();
    expect([r.asked(), r.installed]).toEqual([1, ['0.1.0→2.0.0']]);
    await r.notice.check((why) => { told.push(`${why} · ${String(r.installed.length)} fetched`); });
    expect([r.asked(), r.installed.at(-1), told]).toEqual([1, '0.1.0→3.0.0', ['one may be out · 1 fetched']]);
  });

  it('asks at once and every hour while the daemon lives', () => {
    vi.useFakeTimers();
    try {
      const r = rig({ tag: '0.1.0' });
      r.notice.watch();
      expect(r.asked()).toBe(1);
      vi.advanceTimersByTime(3 * HOUR);
      expect(r.asked()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never asks under a test or an eval set, nor with the check off; a rejected page is a miss', async () => {
    for (const env of [{ NODE_ENV: 'test' }, { VITEST: '1' }, { BRIEFY_EVAL_SET: 'ci' }]) {
      const r = rig({ tag: '2.0.0', env });
      await r.notice.check();
      expect(r.asked()).toBe(0);
    }
    const none = rig({ tag: '2.0.0', version: null });
    await none.notice.check();
    expect([none.installed, none.phases]).toEqual([[], []]);
    // e128-unchanged: a rejected page is distinct from an error Result.
    for (const o of [{ tag: 'v9.9.9', update: { check: false } }, { tag: () => Promise.reject(new Error('no network')) }, { tag: 'v0.1.0' }]) {
      const r = rig(o);
      expect(await r.notice.check()).toBe(o.tag === 'v0.1.0' || o.update?.check === false ? '' : 'the release did not answer');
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
    await Promise.all([r.notice.check(), r.notice.check()]);
    expect(r.installed).toEqual(['0.1.0→2.0.0']);
  });

  it('fetches an installed version no second time while it waits for its restart, and a failed one again', async () => {
    const waiting = rig({ tag: '2.0.0', install: ok({ from: '0.1.0', to: '2.0.0' }) });
    await waiting.notice.check();
    await waiting.notice.check();
    expect([waiting.installed.length, waiting.restarts(), waiting.phases.at(-1)?.kind]).toEqual([1, 1, 'restart']);
    const failed = rig({ tag: '2.0.0', install: err('cut off') });
    await failed.notice.check();
    await failed.notice.check();
    expect(failed.installed.length).toBe(2);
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
