// The chat CLI's background work, read off its `background_tasks_changed` lists and said each time it changes.
import { describe, expect, it } from 'vitest';
import type { CliTask } from '../core/chat-work.js';
import { asStamped, type Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { chatHeard, workNow } from './chat-heard.js';
import type { Provider } from './types.js';
import { workHeard } from './claude-work.js';

const listed = (tasks: readonly Record<string, unknown>[]): Record<string, unknown> => ({ type: 'system', subtype: 'background_tasks_changed', tasks, uuid: 'u', session_id: 's' });
/** Task `a` as said, first heard at `since`. */
const saidA = (since: number): CliTask => ({ id: 'a', kind: 'local_bash', line: 'run a', since });
const task = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ task_id: id, task_type: 'local_bash', description: `run ${id}`, ...more });

const hearing = () => {
  let at = 100;
  const heard = workHeard(() => at), said: (readonly CliTask[])[] = [];
  heard.listen((tasks) => said.push(tasks));
  return { heard, said, later: (ms: number) => { at += ms; } };
};

describe('the chat CLI’s background work', () => {
  it('says each new list whole, keeps when each task was first heard, and leaves out ambient and nested work', () => {
    const { heard, said, later } = hearing();
    heard.heard(listed([task('a'), task('amb', { ambient: true }), task('sub', { parent_task_id: 'a' })]));
    later(50);
    heard.heard(listed([task('a'), task('b', { task_type: 'local_agent', description: 'review\nthe\u001b[31m diff' })]));
    heard.heard(listed([task('a'), task('b', { task_type: 'local_agent', description: 'review\nthe\u001b[31m diff' })]));
    heard.heard({ type: 'system', subtype: 'task_progress', task_id: 'a' });
    expect(said).toEqual([
      [saidA(100)],
      [saidA(100), { id: 'b', kind: 'local_agent', line: 'review the [31m diff', since: 150 }],
    ]);
  });

  it('says none once the list empties and once its session closes, and a task back again counts from then', () => {
    const { heard, said, later } = hearing();
    heard.heard(listed([task('a')]));
    heard.heard(listed([]));
    later(10);
    heard.heard(listed([task('a')]));
    heard.over();
    heard.over();
    expect(said).toEqual([[saidA(100)], [], [saidA(110)], []]);
  });

  it('masks a credential in a task’s words as stored words are', () => {
    const { heard, said } = hearing();
    heard.heard(listed([task('a', { description: `npm publish --token npm_${'a'.repeat(36)}` })]));
    expect(said).toEqual([[{ ...saidA(100), line: 'npm publish --token [secret hidden]' }]]);
  });

  it('lets only the chat open now speak, and clears what the one before ran as the next opens', () => {
    const said: Stamped[] = [];
    const store = { recent: (types: readonly string[]) => ok(said.filter((e) => types.includes(e.type)).slice(-1)) };
    const bus = { emit: (e: Record<string, unknown>) => { said.push(asStamped(e, { seq: said.length + 1, repo: 'f' })); return null; } };
    const seat = () => { let say: (tasks: readonly CliTask[]) => void = () => undefined; return { provider: { work: (l: typeof say) => { say = l; } } as unknown as Provider, say: (tasks: readonly CliTask[]) => { say(tasks); } }; };
    const [old, next] = [seat(), seat()];
    const o = { bus, store, folder: 'f' };
    chatHeard(old.provider, o, { resume: null }, '');
    old.say([saidA(1)]);
    chatHeard(next.provider, o, { resume: null }, '');
    next.say([{ ...saidA(2), id: 'b' }]);
    old.say([]);
    expect(said.map((e) => (e.type === 'chat.work' ? e.tasks.map((t) => t.id) : []))).toEqual([['a'], [], ['b']]);
  });

  it('answers a window that opens later with the newest list this daemon said, and none said before it started', () => {
    const rows: Stamped[] = [asStamped({ type: 'chat.work', tasks: [{ id: 'a', kind: 'local_bash', line: 'old', since: 1 }] }, { seq: 1, at: 10, repo: 'f' })];
    const store = { recent: (types: readonly string[], _limit: number, repo?: string) => ok(rows.filter((r) => types.includes(r.type) && r.repo === repo).slice(-1)) };
    expect(workNow(store, { folder: 'f', since: 20 })).toEqual([]);
    rows.push(asStamped({ type: 'chat.work', tasks: [{ id: 'b', kind: 'monitor', line: 'watch', since: 30 }] }, { seq: 2, at: 30, repo: 'f' }));
    expect([workNow(store, { folder: 'f', since: 20 }), workNow(store, { folder: 'g', since: 20 })]).toEqual([[{ id: 'b', kind: 'monitor', line: 'watch', since: 30 }], []]);
  });
});
