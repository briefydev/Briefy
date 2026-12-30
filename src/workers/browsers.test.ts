// What a task's worker is told of a goal that was cut off after it had pressed something.
import { expect, it, onTestFinished, vi } from 'vitest';
import * as browserGoals from '../browser/goals.js';
import type { Goals } from '../browser/goals.js';
import * as deviceGoals from '../device/goals.js';
import { err, ok } from '../core/result.js';
import { browsersOn } from '../harness/browsers.js';
import { bootHarness, keepingIn } from '../harness/fixture.js';
import { ALLOWS, goalMethodsFixture, goalResultFixture } from './browser-fixture.js';
import type { Browsers } from './browsers.js';
import { GOAL_SPECS, runGoalTool } from './goal-tools.js';
import type { OwnSessions } from './task-goals.js';
import { workerDrive } from '../drive/worker.js';

/** Goals that press a control named as they are asked, and wait for their stop where that is `hang …`. */
const stand = (own?: OwnSessions): { readonly ran: readonly string[]; readonly daemon: () => Browsers; readonly call: (on: Browsers, taskId: string, tool: string, text: string) => Promise<string> } => {
  const h = bootHarness('/r'), ran: string[] = [];
  const pressing = (seed: { readonly signal?: AbortSignal; readonly pressed?: (said: string) => void }): ReturnType<typeof goalMethodsFixture> => {
    const drive: Goals['do'] = async (text) => {
      ran.push(text);
      seed.pressed?.(`these may have run: press "${text}"`);
      if (!text.startsWith('hang')) return goalResultFixture(ok(`done: ${text}`));
      await new Promise((resolve) => { seed.signal?.addEventListener('abort', resolve, { once: true }); });
      return err('stopped');
    };
    return goalMethodsFixture(drive);
  };
  const page = vi.spyOn(browserGoals, 'goalsFor').mockImplementation(pressing), phone = vi.spyOn(deviceGoals, 'deviceGoalsOn').mockImplementation(pressing);
  onTestFinished(() => { page.mockRestore(); phone.mockRestore(); h.store.close(); });
  for (const id of ['a', 'b', 'c']) { h.store.ensureTask(id, 'Send the note', 'browse'); if (own !== undefined) h.store.updateTask(id, { workerId: 'claude-code-1', adapter: 'claude-code' }); }
  return {
    ran,
    daemon: () => browsersOn({ ...h, bus: keepingIn(h.store), ownContext: () => false, traced: () => true, dialledHere: () => false }, () => 'full-auto', own),
    call: async (on, taskId, tool, text) => {
      const spec = GOAL_SPECS.find((g) => g.name === tool) ?? expect.unreachable(`no tool ${tool}`);
      const reply = await runGoalTool(spec, on.accessFor(() => taskId, ALLOWS), { goal: text, claim: text });
      return reply.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
    },
  };
};

it.each([
  ['browser', 'a restart'], ['device', 'a restart'], ['browser', 'a pause'], ['device', 'a pause'],
] as const)('a worker whose %s goal %s cut off is told once what it pressed, before its next goal runs', async (hands, cutBy) => {
  const s = stand(), first = s.daemon();
  const cut = ['a', 'b'].map((id) => s.call(first, id, `${hands}_do`, `hang ${id}`));
  await vi.waitFor(() => { expect(s.ran).toEqual(['hang a', 'hang b']); }, { timeout: 30_000 });
  // Still running, so nothing is cut off yet.
  expect(first.accessFor(() => 'a', ALLOWS).cutOff?.()).toBeNull();
  if (cutBy === 'a pause') { await first.closeAll(); await Promise.allSettled(cut); }
  const next = cutBy === 'a pause' ? first : s.daemon(), ask = (id: string, text: string, tool = 'do'): Promise<string> => s.call(next, id, `${hands}_${tool}`, text);
  expect(await ask('a', 'looked', 'check')).toBe('done: looked');
  const told = await ask('a', 'send');
  expect(told).toContain('these may have run: press "hang a"');
  expect(told).not.toMatch(/hang b|looked/u);
  expect(s.ran).toEqual(['hang a', 'hang b', 'looked']);
  expect([await ask('a', 'send'), await ask('a', 'send more'), await ask('c', 'send c')]).toEqual(['done: send', 'done: send more', 'done: send c']);
  expect(await ask('b', 'send b')).toContain('these may have run: press "hang b"');
  expect(await ask('b', 'send b')).toBe('done: send b');
});

it.each(['browser', 'device'] as const)('a %s goal held in a session of its own that was cut off is told the same way', async (hands) => {
  let held = 0;
  const s = stand({ effort: () => null, sessions: { takesTask: (adapter) => adapter === 'claude-code', hold: (_goal, work) => { held += 1; return work(workerDrive()); } } }), on = s.daemon();
  const cut = s.call(on, 'a', `${hands}_do`, 'hang a');
  await vi.waitFor(() => { expect(s.ran).toEqual(['hang a']); }, { timeout: 30_000 });
  await on.closeAll();
  expect(await cut).toContain('stopped');
  expect(await s.call(on, 'a', `${hands}_do`, 'send')).toContain('these may have run: press "hang a"');
  expect(await s.call(on, 'a', `${hands}_do`, 'send')).toBe('done: send');
  expect([s.ran, held]).toEqual([['hang a', 'send'], 2]);
});
