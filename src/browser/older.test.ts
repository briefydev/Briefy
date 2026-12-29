// A browser whose extension is older than the daemon: its goals are planned the earlier way, by a browse worker, and a
// page it reads is never acted on by the way that needs to be told what an act changed.
import { execFileSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { z } from 'zod';
import { ok } from '../core/result.js';
import { workerDrive, type DriveRoute, type WorkerDrive } from '../drive/worker.js';
import { serveApp } from '../evals/app-fixture.js';
import { evaluate, type Chrome } from '../evals/browser-fixture.js';
import { anotherBrowser, attachWorker, onStand, untilMs, type Stand, type StandOptions } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { browser } from '../tools/browser.js';
import { toolCtx } from '../tools/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { browserBackends } from './backend.js';
import { openTab } from './execute.js';
import { UNSENT } from './older.js';

/** The last commit whose extension says nothing of what it can do. */
const OLDER = 'cd41ce8404bad93fb66cae6a671acb378f7877dd';
const olderBuild = async (): Promise<string> => {
  const dir = await tempDir(), tar = join(dir, 'older.tar');
  execFileSync('git', ['archive', '--output', tar, OLDER]);
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
  execFileSync(process.execPath, ['scripts/extension.mjs'], { cwd: dir, stdio: 'ignore' });
  return join(dir, 'extension', 'dist');
};

/** A press that changes a text and no control. */
const BASKET = `<!doctype html><title>Shop</title><main><button id="add">Add milk</button><p id="count">Basket: 0</p></main><script>
document.getElementById('add').addEventListener('click', () => { document.getElementById('count').textContent = 'Basket: 1'; void fetch('/pressed'); });
</script>`;
const buttonOf = (text: string): string => /button "Add milk"[^\n]*?\[(e\d+)\]/u.exec(text)?.[1] ?? 'none';

/** The two models a goal can be given: a worker that plans it whole, and a conversation that makes each move. */
const planner = (): WorkerDrive['once'] => {
  let asked = 0;
  return (prompt) => {
    asked += 1;
    return Promise.resolve(ok(JSON.stringify(asked === 1
      ? { steps: [{ step: 'click', ref: buttonOf(prompt), does: 'changes', outcome: 'adds milk' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Basket: 1' }] }
      : { pass: true, reason: 'the basket holds one' })));
  };
};
const converse: NonNullable<WorkerDrive['converse']> = (tool) => {
  let said = 0;
  const done = { answer: 'Milk is in the basket.', shows: ['Basket: 1'] }, never = new AbortController();
  return Promise.resolve(ok({
    say: ({ text }) => {
      said += 1;
      return Promise.resolve(ok({ move: tool.shape.parse({ steps: said === 1 ? [{ step: 'click', ref: buttonOf(text), does: 'changes', expect: 'Basket: 1' }] : [], done }) }));
    },
    signal: () => never.signal,
    close: () => Promise.resolve(),
  }));
};

/** Goals through the chat's own tool: which model each was given, what it answered, and how often the page was pressed. */
const shop = async (evalId: string, o: StandOptions, check: (s: { readonly s: Stand; readonly chrome: Chrome; readonly goal: (path: string) => Promise<unknown>; readonly origin: string; readonly presses: () => number }) => Promise<void>): Promise<void> => {
  let presses = 0;
  const served = () => serveApp({ routes: { '/one': BASKET, '/two': BASKET, '/three': BASKET }, apis: { '/pressed': () => { presses += 1; return { status: 200, body: {} }; } } });
  const groups = await onStand(evalId, served, (s, chrome, f) => [['shop', async () => {
    const goal = async (path: string): Promise<unknown> => {
      const given: string[] = [], before = presses;
      const drive: DriveRoute = (work, _tell, _id, { talks } = {}) => {
        given.push(talks === true ? 'conversation' : 'worker');
        return work(talks === true ? { ...workerDrive(), converse } : { ...workerDrive(), once: planner() });
      };
      const ended = await browser.invoke({ do: 'add milk to the basket', url: `${f.origin}${path}` }, { ...toolCtx(), drive });
      if (!ended.ok) throw new Error(ended.error);
      const { done, line } = z.object({ done: z.boolean(), line: z.string() }).parse(ended.value);
      return { done, older: line.includes('older Briefy extension'), given, presses: presses - before };
    };
    await check({ s, chrome, goal, origin: f.origin, presses: () => presses });
    return held([['the goals ended as they should', true]]);
  }]], o);
  expect(groups.flatMap((g) => g.samples.map((sample) => sample.ok))).toEqual([true]);
};

onHost('a goal in a browser with an older extension is planned the earlier way, which is said once', async () => {
  await shop('older', { extension: await olderBuild() }, async ({ goal, origin, presses }) => {
    const planned = { done: true, given: ['conversation', 'worker'], presses: 1 };
    expect(await goal('/one')).toEqual({ ...planned, older: true });
    expect(await goal('/two')).toEqual({ ...planned, older: false });
    const link = browserBackends()?.for({ choose: null, profile: () => 'full-auto' });
    if (link === undefined) throw new Error('no browser in this process');
    const tab = await openTab(link, `${origin}/three`), before = presses();
    if (!tab.ok) throw new Error(tab.error);
    const look = await tab.value.look();
    if (!look.ok) throw new Error(look.error);
    const did = await tab.value.act([{ step: 'click', ref: buttonOf(look.value.kept.lines.join('\n')), expect: 'Basket: 1' }], look.value);
    tab.value.close();
    expect(did.ok && did.value.receipts).toMatchObject([{ outcome: 'failed', why: UNSENT }]);
    expect(presses()).toBe(before);
  });
}, 240_000);

/** A window of this browser brought to the front, and the daemon driving it. */
const toFront = async (s: Stand, chrome: Chrome, { acts }: { readonly acts: boolean }): Promise<void> => {
  const worker = await attachWorker(chrome);
  if (worker === null) throw new Error('the extension has no worker');
  await evaluate(chrome, worker, `chrome.windows.create({ url: 'about:blank', focused: true }).then(() => true)`);
  expect(await untilMs(() => s.link().connection()?.acts === acts, 10_000), `the browser in front ${acts ? 'can' : 'cannot'} act`).not.toBeNull();
};

onHost('with two browsers connected, each goal goes the way of the browser it runs in', async () => {
  await shop('beside', { extension: await olderBuild() }, async ({ s, chrome, goal }) => {
    const newer = await anotherBrowser(s);
    try {
      expect(await untilMs(() => s.link().browsers().length === 2, 20_000)).not.toBeNull();
      await toFront(s, newer, { acts: true });
      expect(await goal('/one')).toEqual({ done: true, older: false, given: ['conversation'], presses: 1 });
      await toFront(s, chrome, { acts: false });
      expect(await goal('/two')).toEqual({ done: true, older: true, given: ['conversation', 'worker'], presses: 1 });
      expect(s.link().browsers()).toHaveLength(2);
    } finally {
      await newer.close();
    }
  });
}, 240_000);

onHost('a goal in a browser with this extension is held in a conversation, with nothing said of the extension', async () => {
  await shop('newer', {}, async ({ goal }) => {
    expect(await goal('/one')).toEqual({ done: true, older: false, given: ['conversation'], presses: 1 });
  });
}, 120_000);
