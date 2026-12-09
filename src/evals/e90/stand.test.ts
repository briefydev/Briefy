// E90's worker started before its spec was written (S205), so a report it makes first is asked again with the spec
// (`spec-beside.ts owed`): a second input to the same worker. The journey answers one push card; a worker that asked
// again on that input drew a second card, and task #1 never ended (main at 117acb89, after g38).
import { describe, expect, it } from 'vitest';
import { asStamped } from '../../core/events.js';
import { emitted, mount } from '../../engine/drive-fixture.js';
import type { Decision, PermissionRequest } from '../../workers/adapter.js';
import { rawSpawn } from '../../workers/fixture.js';
import type { WorkerEvent } from '../kit.js';
import { DONE, LINE, PUSH, screen, worker } from './stand.js';

const sentTwice = async (): Promise<{ readonly asked: readonly PermissionRequest[]; readonly legs: readonly (readonly WorkerEvent[])[] }> => {
  const asked: PermissionRequest[] = [];
  const onPermission = (req: PermissionRequest): Promise<Decision> => {
    asked.push(req);
    return Promise.resolve('allow');
  };
  const spawned = worker().spawn(rawSpawn({ cwd: '/nowhere', onPermission }));
  const legs: WorkerEvent[][] = [];
  for (const input of ['the line, before its spec', 'Your report came before this task’s spec reached you.']) {
    const events: WorkerEvent[] = [];
    for await (const e of spawned.send(input)) events.push(e);
    legs.push(events);
  }
  return { asked, legs };
};

describe("E90's worker", () => {
  it('asks leave for the push on its first input only, and reports on both', async () => {
    const { asked, legs } = await sentTwice();
    expect(asked).toEqual([PUSH]);
    expect(legs.map((events) => events.filter((e) => e.type === 'tool').length)).toEqual([1, 0]);
    expect(legs.map((events) => events.filter((e) => e.type === 'output' && e.output.kind === 'report').length)).toEqual([1, 1]);
  });
});

describe("E90's completion notice", () => {
  it.each([{ cols: 120, rows: 40 }, { cols: 80, rows: 24 }])('reads the complete title at $cols×$rows', (size) => {
    const m = mount({ size });
    const news = 'task #1 done — pushed the branch · /report 1 has the details';
    const events = [
      { type: 'task.created', taskId: '1', brief: LINE, compiled: null },
      { type: 'turn.started', turnId: 'news', kind: 'event', input: `event: ${news}` },
      { type: 'turn.delta', turnId: 'news', text: news },
      { type: 'turn.done', turnId: 'news', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 0 },
    ];
    try {
      emitted(m, ...events.map((e, i) => asStamped(e, { seq: i + 1, at: Date.now(), repo: '/r/triage' })));
      expect(screen(m)).toContain(DONE);
    } finally {
      m.app.quit();
    }
  });
});
