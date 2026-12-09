// A report whose own spec was kept after it is not a report for an earlier request; anything else that moved still is.
import { describe, expect, it, onTestFinished } from 'vitest';
import { rebriefedRequest, taskRequest } from '../memory/task-completion.js';
import { freshStore } from './fixture.js';
import { inputBasis, rebriefed } from './task-completion.js';

const filed = () => {
  const store = freshStore();
  onTestFinished(() => { store.close(); });
  const made = store.addTask('add hello.txt', 'implement');
  if (!made.ok) throw made.error;
  return { store, id: made.value, was: inputBasis(store, made.value) };
};
const now = (store: ReturnType<typeof freshStore>, id: string): string => {
  const read = taskRequest(store, id);
  if (!read.ok) throw read.error;
  return read.value;
};

describe('a request whose brief alone moved', () => {
  it('is the request the kept spec left, for the report that wrote that spec', () => {
    const { store, id, was } = filed();
    expect(rebriefedRequest(store, id, was)).toBeNull();
    expect(store.updateTask(id, { brief: `${was.brief}\nSpec:\nAccept: WHEN hello.txt is read, THE SYSTEM SHALL say hello` }).ok).toBe(true);
    const moved = rebriefedRequest(store, id, was);
    expect(moved?.request).toBe(now(store, id));
    expect(moved?.request).not.toBe(was.request);
    const p = { taskId: id, request: was.request, requestBrief: was.brief };
    expect(rebriefed(store, p, { kept: true })).toEqual({ taskId: id, request: moved?.request, requestBrief: moved?.brief });
    expect(rebriefed(store, p, { kept: false })).toBe(p);
  });

  it.each([
    ['a tell', (store: ReturnType<typeof freshStore>, id: string) => store.appendEvent({ type: 'task.told', taskId: id, text: 'keep the old name too', seq: store.lastSeq() + 1, at: Date.now(), repo: '' }).ok],
    ['its mode', (store: ReturnType<typeof freshStore>, id: string) => store.updateTask(id, { mode: 'investigate' }).ok],
  ] as const)('is still a changed request where %s moved with it', (_what, move) => {
    const { store, id, was } = filed();
    expect(store.updateTask(id, { brief: `${was.brief}\nSpec:\nAccept: WHEN hello.txt is read, THE SYSTEM SHALL say hello` }).ok).toBe(true);
    expect(move(store, id)).toBe(true);
    expect(now(store, id)).not.toBe(was.request);
    expect(rebriefedRequest(store, id, was)).toBeNull();
    const p = { taskId: id, request: was.request, requestBrief: was.brief };
    expect(rebriefed(store, p, { kept: true })).toBe(p);
  });
});
