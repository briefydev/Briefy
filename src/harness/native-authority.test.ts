import { expect, it, onTestFinished, vi } from 'vitest';
import { err, type Result } from '../core/result.js';
import { freshStore, recording } from './fixture.js';
import { nativeRefused } from '../core/words.js';
import { nativeRequestAuthority, nativeSessionAuthority } from './native-authority.js';

const refused = (result: Result<void, string>, text: string): void => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected an authority refusal');
  expect(result.error).toContain(text);
};

const policy = () => {
  const store = freshStore();
  onTestFinished(() => { store.close(); });
  const rule = (text: string, repo: string | null = '/r', tags: readonly string[] = []) => {
    const kept = store.insertMemory({ text, kind: 'rule', source: 'user', ...(repo === null ? {} : { repo, here: true }), tags: [...tags] });
    if (!kept.ok) throw kept.error;
  };
  return { store, rule, read: (task: string | null = null) => nativeSessionAuthority(store, '/r', task) };
};

// 2026-11-16: the thread asks before each act and `forbid` refuses what a rule refuses (`workers/native-asks.ts`); a
// rule that asks the owner first has no card per act on this route.
it.each(['ask me before deploy', 'ask me before git push'])('refuses an unrestricted session under explicit ask-first rule %s', (text) => {
  const p = policy();
  p.rule(text);
  refused(p.read(), text);
});

/** The session runs: nothing in force holds it back. */
const runs = (p: ReturnType<typeof policy>): void => { expect(p.read()).toEqual({ ok: true, value: undefined }); };
/** A session under these project rules, which runs. */
const runsUnder = (...texts: readonly string[]): void => {
  const p = policy();
  for (const text of texts) p.rule(text);
  runs(p);
};

it.each(['never run git push', 'never read "*.pem" files', 'never touch src/legacy/', 'never deploy on fridays'])('lets a session run under refusing rule %s, held at each act', (text) => {
  runsUnder(text);
});

it('allows ordinary session authority with advice, checks and supervisor preferences', () => {
  runsUnder('Use plain words', 'always run npm test before every commit', 'never ask me', 'allow co-author lines');
});

it('leaves a co-author denial, project or declared, to each act', () => {
  const p = policy();
  p.rule('never add co-author lines', null);
  p.rule('allow co-author lines');
  runs(p);
  const team = p.store.insertMemory({ text: 'never add co-author lines', kind: 'rule', source: '.briefy.json', repo: '/r', here: true });
  if (!team.ok) throw team.error;
  runs(p);
});

it('reads only the current project and goal, and rechecks newly saved restrictions', () => {
  const p = policy();
  p.rule('never run npm', '/other');
  p.rule('never deploy', '/r', ['goal:g77']);
  expect(p.read().ok).toBe(true);
  const task = p.store.addTask('ordinary work', 'implement');
  if (!task.ok) throw task.error;
  p.store.updateTask(task.value, { repo: '/r', goalId: 'g19' });
  expect(p.read(task.value).ok).toBe(true);
  p.rule('ask me before deploy', '/r', ['goal:g19']);
  refused(p.read(task.value), 'ask me before deploy');
});

it('includes global restrictions without consuming overrides or recording an attempted action', () => {
  const p = policy();
  p.rule('ask me before git push', null);
  const consume = vi.spyOn(p.store, 'consumeOverride');
  const fired = vi.spyOn(p.store, 'fired');
  expect(p.read().ok).toBe(false);
  expect(consume).not.toHaveBeenCalled();
  expect(fired).not.toHaveBeenCalled();
});

it('fails closed for a missing task or unreadable policy store', () => {
  const p = policy();
  expect(p.read('missing').ok).toBe(false);
  vi.spyOn(p.store, 'byKind').mockReturnValue(err(new Error('disk unavailable')));
  refused(p.read(), 'cannot read');
});

it('marks initial production authority refusal as policy, not a repairable work failure', () => {
  const p = policy();
  p.rule('ask me before git push');
  const result = p.read();
  if (result.ok) throw new Error('expected refusal before initial admission');
  expect(nativeRefused(result.error)).toBe(true);
});

it('keeps the captured request fixed while reading committed steering', () => {
  const p = policy();
  expect(p.store.ensureTask('1', 'ordinary task', 'implement').ok).toBe(true);
  const original = nativeRequestAuthority(p.store, '1', 'captured');
  const before = original.current();
  expect(recording(p.store).bus.emit({ type: 'task.told', taskId: '1', text: 'new requirement' })).not.toBeNull();
  expect(original.expected).toBe('captured');
  expect(original.current()).not.toEqual(before);
});
