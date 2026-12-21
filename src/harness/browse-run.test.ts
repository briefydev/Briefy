import { createServer } from 'node:net';
import { describe, expect } from 'vitest';
import { onHost } from '../workers/jail-fixture.js';
import { browseRun } from './browse-run.js';
import { goalsSaying } from './fixture.js';


const listen = (): Promise<{ readonly port: number; readonly close: () => void }> =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const at = server.address();
      resolve({ port: typeof at === 'object' && at !== null ? at.port : 0, close: () => { server.close(); } });
    });
  });

describe('browseRun', () => {
  onHost('checks only when something answers on the task\'s port, whatever the brief says, and says why when there is no Chrome', async () => {
    const calls: string[] = [];
    const off = await listen();
    off.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(await browseRun({ goals: goalsSaying(calls, []), brief: 'run it and test the login', port: off.port })).toEqual([]);
    expect(await browseRun({ goals: null, brief: 'run it and check the login', port: off.port })).toEqual([]);
    expect(calls).toEqual([]);
    const up = await listen();
    expect(await browseRun({ goals: null, brief: 'start the dev server', port: up.port })).toEqual([{ name: 'browser', ok: true, warning: true, evidence: 'warning: no paired Chrome on this daemon — nothing was checked in the browser; `briefy browser pair`' }]);
    expect(await browseRun({ goals: goalsSaying(calls, [{ check: 'expect text Welcome', ok: true }]), brief: 'start the dev server', port: up.port })).toEqual([{ name: 'browser: expect text Welcome', ok: true, evidence: 'holds' }]);
    up.close();
    expect(calls).toEqual([`test the app at http://127.0.0.1:${String(up.port)}: start the dev server @ http://127.0.0.1:${String(up.port)}`]);
  });

  onHost('drives the brief as a test on the app\'s port and reports every finding as a check that never refuses (D9)', async () => {
    const calls: string[] = [];
    const up = await listen();
    const checks = await browseRun({ goals: goalsSaying(calls, [{ check: 'expect text Welcome', ok: true }, { check: 'the login works', ok: false, why: 'the password field is missing' }]), brief: 'run it and test the login', port: up.port });
    up.close();
    expect(calls).toEqual([`test the app at http://127.0.0.1:${String(up.port)}: run it and test the login @ http://127.0.0.1:${String(up.port)}`]);
    expect(checks).toEqual([{ name: 'browser: expect text Welcome', ok: true, evidence: 'holds' }, { name: 'browser: the login works', ok: true, warning: true, evidence: 'warning: the password field is missing' }]);
  });

  onHost('replays the repo\'s recordings on the app and carries each as a check: held with no diff, a warning with the diffs or why it could not be verified (T7, D9)', async () => {
    const calls: string[] = [];
    const up = await listen();
    const live: string[] = [];
    const session = { id: 4, at: 1, href: 'http://127.0.0.1:5173/list', steps: 3 };
    const checks = await browseRun({
      goals: goalsSaying(calls, []),
      brief: 'run it and test it',
      port: up.port,
      replay: (origin) => {
        live.push(origin);
        return Promise.resolve([
          { session, steps: [], diffs: [], verified: true, why: '', pixels: 'no odiff on this machine' },
          { session: { ...session, id: 5 }, steps: [], diffs: [{ at: 0, kind: 'dom', before: 'List', after: 'Todo list' }, { at: 2, kind: 'route', before: '/a', after: '/b' }], verified: true, why: '', pixels: 'compared' },
          { session: { ...session, id: 6 }, steps: [], diffs: [], verified: false, why: 'could not verify: step 2 click "Save": nothing called button "Save" on this page — steps 2–3 not replayed', pixels: 'no pictures' },
        ]);
      },
    });
    up.close();
    expect(live).toEqual([`http://127.0.0.1:${String(up.port)}`]);
    expect(checks).toEqual([
      { name: 'browser: recording 4 (3 steps)', ok: true, evidence: 'recording 4 · 3 steps · no diffs · pixels: no odiff on this machine' },
      { name: 'browser: recording 5 (3 steps)', ok: true, warning: true, evidence: 'warning: 2 diffs · step 0 dom: − List + Todo list · step 2 route: − /a + /b' },
      { name: 'browser: recording 6 (3 steps)', ok: true, warning: true, evidence: 'warning: could not verify: step 2 click "Save": nothing called button "Save" on this page — steps 2–3 not replayed' },
    ]);
  });
});
