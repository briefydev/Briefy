import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachHere } from '../engine/attach.js';
import { wireTo } from '../evals/client-fixture.js';
import { listen, standUp } from '../evals/daemon-fixture.js';
import { onSocket } from '../workers/jail-fixture.js';
import { router } from './serve.js';
import { upgradeWith } from './install.js';
import type { Updated } from './self-update.js';
import { updateNotice } from './update-notice.js';

type Rig = { readonly notice: ReturnType<typeof updateNotice>; readonly asked: () => number; readonly cfg: () => Config; readonly installed: string[]; readonly restarts: () => number; readonly logged: string[] };

const rig = (o: { readonly tag: string | (() => Promise<string>); readonly env?: NodeJS.ProcessEnv; readonly version?: string | null; readonly auto?: boolean; readonly install?: Result<Updated, string>; readonly update?: Partial<Config['update']>; readonly now?: () => number }): Rig => {
  let cfg: Config = { ...DEFAULT_CONFIG, update: { ...DEFAULT_CONFIG.update, auto: o.auto ?? true, ...o.update } };
  let asked = 0;
  let restarts = 0;
  const installed: string[] = [];
  const logged: string[] = [];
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
    install: (latest, current) => {
      installed.push(`${current}→${latest.version}`);
      return Promise.resolve(o.install ?? ok({ current }));
    },
    restart: () => {
      restarts += 1;
    },
    log: (line) => logged.push(line),
    now: o.now ?? (() => 5000),
    env: o.env ?? {},
  });
  return { notice, asked: () => asked, cfg: () => cfg, installed, restarts: () => restarts, logged };
};

const DAY = 86_400_000;
const LINE = `briefy 9.9.9 is out · ${upgradeWith()}`;

describe('the update notice (T30)', () => {
  it('asks the release when due, keeps the answer, and greets once', async () => {
    const r = rig({ tag: '2.0.0' });
    await r.notice.check();
    expect(r.asked()).toBe(1);
    // e128-ladder and e128-starts-over: original inputs and negative twins.
    for (const days of [[0, 1 / DAY, 1, 1 + 1 / DAY, 3, 3 + 1 / DAY, 10, 17], [0, 3, 4, 5]]) {
      let now = 1_000_000;
      let tag = 'v9.9.9';
      const seen: number[] = [];
      const walk = rig({ tag: () => { seen.push(now); return Promise.resolve(tag); }, now: () => now });
      const said: string[] = [];
      for (const day of days) {
        now = 1_000_000 + Math.round(day * DAY);
        if (day === 5) tag = 'v10.0.0';
        await walk.notice.check();
        said.push(await walk.notice.greet());
      }
      expect(said).toEqual(days.length === 8 ? [LINE, '', LINE, '', LINE, '', LINE, LINE] : [LINE, LINE, '', `briefy 10.0.0 is out · ${upgradeWith()}`]);
      expect(seen).toEqual((days.length === 8 ? [0, 1, 3, 10, 17] : [0, 3, 4, 5]).map((day) => 1_000_000 + day * DAY));
    }
    expect(r.cfg().update).toMatchObject({ latest: '2.0.0', checkedAt: 5000 });
    expect(await r.notice.greet()).toBe(`briefy 2.0.0 is out · ${upgradeWith()}`);
    expect(await r.notice.greet()).toBe('');
    await r.notice.check();
    expect(r.asked()).toBe(1);
  });

  it('never asks under a test or an eval set, nor with no version to compare, nor with the check off', async () => {
    for (const env of [{ NODE_ENV: 'test' }, { VITEST: '1' }, { BRIEFY_EVAL_SET: 'ci' }]) {
      const r = rig({ tag: '2.0.0', env });
      await r.notice.check();
      expect(r.asked()).toBe(0);
      expect(await r.notice.greet()).toBe('');
    }
    const none = rig({ tag: '2.0.0', version: null });
    await none.notice.check();
    expect(await none.notice.greet()).toBe('');
    expect(none.installed).toEqual([]);
    // e128-unchanged: a rejected page is distinct from an error Result.
    for (const o of [{ tag: 'v9.9.9', update: { check: false } }, { tag: () => Promise.reject(new Error('no network')) }, { tag: 'v0.1.0' }]) {
      const r = rig(o);
      await r.notice.check();
      expect(await r.notice.greet()).toBe('');
      expect(r.asked()).toBe(o.update?.check === false ? 0 : 1);
      expect(r.installed).toEqual([]);
    }
  });

  onSocket('delivers the update and upgrade once in the real attach note (e128)', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'e128-'));
    const stood = await standUp(cwd);
    let r = rig({ tag: '', update: { ran: '0.0.9' } });
    const route = router(stood.repos, { greet: () => r.notice.greet() }).route;
    const attach = route('repo.attach', { cwd });
    if (attach === null) throw new Error('repo.attach was not routed');
    const socket = await listen({ ...stood, routes: new Map([['repo.attach', attach]]) }, 'e128-');
    const wire = await wireTo(socket.path);
    // E128 sent {cwd} afresh each time, rather than moving an attached client.
    const note = async (): Promise<string> => {
      wire.attach('');
      return (await attachHere(wire, cwd)).note;
    };
    try {
      await r.notice.check();
      expect(await note()).toBe('updated to 0.1.0');
      expect(await note()).toBe('');
      r = rig({ tag: 'v9.9.9', update: { ran: '0.0.9' } });
      await r.notice.check();
      expect(await note()).toBe(`updated to 0.1.0 · ${LINE}`);
      expect(await note()).toBe('');
      for (const o of [{ tag: 'v9.9.9', update: { check: false } }, { tag: () => Promise.reject(new Error('no network')) }, { tag: 'v0.1.0' }, { tag: 'v9.9.9', env: { BRIEFY_EVAL_SET: 'ci' } }]) {
        r = rig(o);
        await r.notice.check();
        expect(await note()).toBe('');
        expect(r.asked()).toBe(o.update?.check === false || o.env !== undefined ? 0 : 1);
      }
    } finally {
      wire.close();
      await socket.close();
      await stood.close();
    }
  });
});

describe('an install updates itself (2026-10-13)', () => {
  it('brings this copy to a newer release and restarts the daemon at its safe point', async () => {
    const r = rig({ tag: '2.0.0', install: ok({ from: '0.1.0', to: '2.0.0' }) });
    await r.notice.check();
    expect([r.installed, r.restarts()]).toEqual([['0.1.0→2.0.0'], 1]);
  });

  it('restarts nothing where nothing was installed: a checkout, an npm install, this version already', async () => {
    const r = rig({ tag: '2.0.0' });
    await r.notice.check();
    expect([r.installed, r.restarts()]).toEqual([['0.1.0→2.0.0'], 0]);
    const same = rig({ tag: '0.1.0' });
    await same.notice.check();
    expect(same.installed).toEqual([]);
  });

  it('with auto off, only the line', async () => {
    const r = rig({ tag: '2.0.0', auto: false });
    await r.notice.check();
    expect([r.installed, r.restarts()]).toEqual([[], 0]);
    expect(await r.notice.greet()).toBe(`briefy 2.0.0 is out · ${upgradeWith()}`);
  });

  it('a failed update is logged, the daemon stays, and the line still says it is out', async () => {
    const r = rig({ tag: '2.0.0', install: err('the 2.0.0 binary did not download') });
    await r.notice.check();
    expect([r.restarts(), r.logged]).toEqual([0, ['update to 2.0.0: the 2.0.0 binary did not download']]);
    expect(await r.notice.greet()).toBe(`briefy 2.0.0 is out · ${upgradeWith()}`);
  });
});
