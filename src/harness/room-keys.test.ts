// `/room keys` and `/room revoke` (keyless rooms, task row 26, P5): each masked login in use, by its task — never a
// value — and a task's login cut.
import { describe, expect, it } from 'vitest';
import { taskRows, type Store } from '../memory/store.js';
import { createLoginMask } from '../workers/egress-link.js';
import { type Lease } from '../workers/login-mask.js';
import { freshStore } from './fixture.js';
import { keysSaid, revokeSaid } from './room-keys.js';

/** A lease as a forwarder keeps one, for worker `who`. */
const lease = (who: string, o: Partial<Lease> = {}): Lease => ({ who, source: 'the key you gave it here', host: 'api.example', calls: 3, last: 1000, paths: [['POST /v1/messages', 3]], blocked: 0, refused: [], unsigned: 0, ...o });

/** A task filed and given worker `who`: its id. */
const taskFor = (store: Store, who: string): string => {
  const id = store.addTask('a room', 'implement');
  if (!id.ok) throw id.error;
  store.updateTask(id.value, { workerId: who });
  return id.value;
};

describe('/room keys', () => {
  it('lists each masked login by its task — its calls and refusals, never a value — and one task’s paths', () => {
    const store = freshStore();
    const id = taskFor(store, 'w-7');
    const rows = taskRows(store);
    const said = keysSaid([lease('w-7', { blocked: 1, refused: ['POST /api/oauth/x'] }), lease('w-9', { last: 0, unsigned: 3 })], rows, { task: '', now: 13_000 });
    expect(said).toContain(`#${id} · api.example · the key you gave it here · 3 calls · 1 refused: POST /api/oauth/x · last 12s ago`);
    expect(said).toContain('a worker not on this board · api.example · the key you gave it here · 3 calls · 0 refused · 3 with no login to carry them · no call yet');
    expect(keysSaid([lease('w-7')], rows, { task: id, now: 13_000 })).toContain('    POST /v1/messages × 3');
    expect(keysSaid([], rows, { task: '', now: 0 })).toBe('no masked login in use — an agent or a worker holds one while it runs');
  });

  it('cuts a task’s login, and says when there is none to cut', async () => {
    const store = freshStore();
    const id = taskFor(store, 'w-cut');
    const masks = createLoginMask({ upstream: { host: '127.0.0.1', port: 9, secure: false } });
    await masks.ready();
    masks.mask(() => Promise.resolve('real'), { who: 'w-cut', source: 'a test' });
    expect(revokeSaid(taskRows(store), id)).toBe(`#${id}’s login cut — its next call is refused; opening the agent again gives it a new one`);
    expect(masks.leases()).toEqual([]);
    expect(revokeSaid(taskRows(store), id)).toBe(`#${id} holds no masked login`);
    expect(revokeSaid(taskRows(store), '999')).toBe('no task #999 here');
  });
});
