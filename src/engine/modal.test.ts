// §1 — a dialog that scrolls goes back to its top when it becomes a **different** dialog, and stays where you
// left it while it is the same one. The key was the dialog's *kind*, and two `/why` reports in a row share a
// kind and carry no question — so the second one opened at the row the first had been scrolled to, which is a
// report whose first line nobody read (R20 review).
import { describe, expect, it } from 'vitest';
import { createSession, type ClientProps } from './session.js';
import { modalScroller } from './modal.js';
import { fakeClient, TEST_CAPS } from '../evals/frame-fixture.js';
import { screenFromEvent } from '../ui/screens/from-events.js';
import type { Attachment } from './attach.js';
import type { Stamped } from '../core/events.js';
import type { Ui } from '../ui/keymap.js';

const attachment: Attachment = { repo: '/home/dev/p-map', candidate: 'fake:one', adapters: ['raw-openai'], pending: [], fronts: null, board: [], profile: 'auto-edits', tail: [] };

const booted = () => createSession({ client: fakeClient(() => null).client, caps: TEST_CAPS, windowTokens: 1, ...attachment } satisfies ClientProps, { cols: 100, rows: 30 });

/** One `/why` record as the daemon puts it on the bus, named by its own text. */
const why = (text: string): Stamped => ({ type: 'memory.why', id: 7, kind: 'rule', text, bornAt: 0, source: 'turn:t1', provenance: 'user', why: '', corrections: [], target: 'hook', targetDetail: 'the pre-tool hook refuses the command', fired: 3, lastFiredAt: 0, overrides: 0, scope: null, seq: 1, at: 1 });

const scenarios: readonly { readonly name: string; readonly first: Partial<Ui>; readonly next: readonly Partial<Ui>[] }[] = [
  { name: 'reports', first: { screen: screenFromEvent(why('never run git push')) }, next: [{ screen: screenFromEvent(why('always run the tests first')) }] },
  { name: 'usage pages and tasks', first: { usage: { taskId: null } }, next: [{ usage: { taskId: null, details: true } }, { usage: { taskId: '159' } }] },
];

describe('the scroll of a dialog settles when the dialog changes', () => {
  it.each(scenarios)('holds the same dialog and starts new $name at the top', ({ first, next }) => {
    const s = booted();
    const modal = modalScroller(s);
    s.patch(first);
    modal.settle();
    s.patch({ modalScroll: 4 });
    modal.settle();
    expect(s.state().ui.modalScroll).toBe(4);
    for (const change of next) {
      s.patch({ ...change, modalScroll: 4 });
      modal.settle();
      expect(s.state().ui.modalScroll).toBe(0);
    }
  });
});

it('routes Enter from the usage action shown by the current session frame', async () => {
  const { NO_KEYS, routeKey } = await import('../ui/keymap.js');
  const s = booted();
  s.event({ type: 'task.created', taskId: '159', brief: '', compiled: null, seq: 0, at: 0, repo: attachment.repo });
  s.event({ type: 'task.started', taskId: '159', workerId: 'w159', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: 1, repo: attachment.repo });
  s.patch({ usage: { taskId: '159' } });
  const enter = () => routeKey(s.keyContext('', { ...NO_KEYS, return: true }));
  expect(enter()).toEqual([]);
  s.patch({ usage: { taskId: '159', details: true } });
  expect(enter()).toContainEqual({ type: 'open-switch', taskId: '159' });
  s.patch({ usage: { taskId: '159' } });
  s.event({ type: 'worker.meter', taskId: '159', workerId: 'w159', meter: { limits: [{ used: 100, resets: Date.now() + 60000, minutes: 300 }] }, seq: 2, at: 2, repo: attachment.repo });
  expect(enter()).toContainEqual({ type: 'open-switch', taskId: '159' });
  s.event({ type: 'worker.meter', taskId: '159', workerId: 'w159', meter: { limits: [{ used: 10, resets: Date.now() + 60000, minutes: 300 }] }, seq: 3, at: 3, repo: attachment.repo });
  expect(enter()).toEqual([]);
});
