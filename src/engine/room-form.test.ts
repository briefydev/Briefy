// `+`'s form on a room (the owner, 2026-10-01): it opens on what you are in, offers the CLIs the daemon's own checks
// said a room opens on, and Enter opens the room in a tab of its own with your keys — or says why not, words kept.
import { describe, expect, it } from 'vitest';
import { fakeClient, frontList } from '../evals/frame-fixture.js';
import { dropTab, newTab, tabOf } from '../ui/cockpit-tree.js';
import { openForm, openFromForm } from './room-open.js';
import { sessionOn, taskStarted, until } from './loop-fixture.js';
import { click, mount, sent, settle } from './drive-fixture.js';
import type { Session } from './session.js';

const CLIS = [{ id: 'gemini', models: [] }, { id: 'codex', models: [] }];

const rig = (room: (params: unknown) => unknown) => {
  const fake = fakeClient((method, params) => (method === 'room.clis' ? CLIS : method === 'task.room' ? room(params) : null), (method) => (method === 'task.room' && room(null) === null ? 'no codex on your PATH to open a room with — install it, then /room codex' : null));
  const s = sessionOn(fake.client, { repo: '/demo' });
  const calls: { readonly method: string; readonly params?: unknown }[] = [];
  const d = { call: (method: string, params?: unknown) => { calls.push({ method, params }); }, say: (): void => undefined, changed: (): void => undefined };
  return { fake, s, calls, d };
};

const inRoom = (s: Session): void => {
  for (const e of taskStarted({ taskId: '110', workerId: 'w110', repo: '/demo', brief: 'room · your own CLI' })) s.event(e);
  s.event({ type: 'task.started', taskId: '110', workerId: 'w110', adapter: 'gemini', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 3, at: 3, repo: '/demo' });
  s.patch({ attached: '110', selected: '110', focus: 'pty' });
};

/** `+`, its CLIs in, `fix the login` typed; then Enter on the codex chip (`entered`). */
const typedInForm = async (s: Session, d: Parameters<typeof openFromForm>[1]): Promise<void> => {
  openForm(s, d.changed);
  await until(() => (s.state().ui.newPick?.offers.length ?? 0) > 0);
  s.patch({ newTask: 'fix the login' });
};
const entered = (s: Session, d: Parameters<typeof openFromForm>[1]): void => { openFromForm(s, d, { cli: 'codex', prompt: 'fix the login' }); };

/** A session whose box holds the line, the daemon to answer `#112`. Enter is the test's own: the answer is on its way from there. */
const formTyped = async (): Promise<ReturnType<typeof rig>> => {
  const r = rig(() => ({ taskId: '112', signIn: '' }));
  await typedInForm(r.s, r.d);
  return r;
};

describe('the + form', () => {
  it('opens on a task outside a room, and offers the CLIs the daemon’s checks said a room opens on', async () => {
    const { s, d } = rig(() => null);
    openForm(s, d.changed);
    expect(s.state().ui.newPick?.on).toBe('task');
    await until(() => (s.state().ui.newPick?.offers.length ?? 0) > 0);
    expect(s.state().ui.newPick?.offers.map((o) => o.id)).toEqual(['gemini', 'codex']);
  });

  it('opens on the CLI of the room you are in', () => {
    const { s, d } = rig(() => null);
    inRoom(s);
    openForm(s, d.changed);
    expect(s.state().ui.newPick?.on).toBe('gemini');
  });

  it('opens the room in a tab of its own, leaves the one you were in, and gives the new one your keys', async () => {
    const { s, calls, d, fake } = rig(() => ({ taskId: '112', signIn: '' }));
    inRoom(s);
    await typedInForm(s, d);
    entered(s, d);
    // The box is gone and its tab stands at once, before the daemon answers (2026-12-13: forty seconds on the box).
    expect([s.state().ui.newTask, tabOf(s.state().ui.cockpit).label]).toEqual([null, 'Opening codex']);
    await until(() => calls.some((c) => c.method === 'task.attach'));
    expect(fake.asked.find((a) => a.method === 'task.room')?.params).toEqual({ cli: 'codex', prompt: 'fix the login' });
    expect(calls.map((c) => c.method)).toEqual(['task.detach', 'task.attach']);
    expect([s.state().ui.newTask, s.state().ui.attached, s.state().ui.focus, tabOf(s.state().ui.cockpit).label]).toEqual([null, '112', 'pty', '#112']);
    // Nothing of "Starting codex" stays over the agent's screen.
    expect(s.state().ui.commandReads).toEqual({});
  });

  it('opens behind, and takes no keys, where you moved to another tab while it started', async () => {
    const { s, calls, d } = await formTyped(); entered(s, d);
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: true } });
    await until(() => s.state().ui.cockpit.tabs.some((t) => t.label === '#112'));
    expect([s.state().ui.cockpit.front, s.state().ui.attached, calls, s.state().ui.cockpit.tabs.some((t) => t.label === 'Opening codex')]).toEqual([true, null, [], false]);
  });

  it('stands in front and leaves the keys in the composer where you had begun to write there', async () => {
    const { s, calls, d } = await formTyped(); entered(s, d);
    s.set({ editor: { ...s.state().editor, text: 'and then' } });
    await until(() => tabOf(s.state().ui.cockpit).label === '#112');
    expect([s.state().ui.focus, s.state().ui.attached, s.state().editor.text, calls]).toEqual(['input', null, 'and then', []]);
  });

  it('refused after you went on elsewhere, says so in the corner and opens no box over it', async () => {
    const { s, d } = rig(() => null), said: string[] = [];
    const heard = { ...d, say: (text: string): void => { said.push(text); } };
    await typedInForm(s, heard);
    entered(s, heard);
    s.patch({ cockpit: { ...s.state().ui.cockpit, front: true } });
    await until(() => said.length > 0);
    expect([s.state().ui.newTask, s.state().ui.cockpit.tabs.length, said[0]?.startsWith('codex did not open — no codex on your PATH')]).toEqual([null, 0, true]);
    expect(s.state().editor.history.at(-1)).toBe('fix the login');
  });

  it('leaves no tab saying it opens where the daemon came back before it answered', async () => {
    const { s, fake, d } = await formTyped(); entered(s, d);
    s.set({ attached_seq: s.state().attached_seq + 1 });
    await until(() => fake.calls.includes('task.room') && s.state().ui.cockpit.tabs.length === 0);
    expect(s.state().ui.commandReads).toEqual({});
  });

  it('drops no tab that took its place after you closed it by hand', async () => {
    const { s, fake, d } = await formTyped(); entered(s, d);
    const empty = dropTab(s.state().ui.cockpit, s.state().ui.cockpit.at);
    s.patch({ cockpit: newTab({ ...empty, front: false }, { label: 'mine' }) });
    s.set({ attached_seq: s.state().attached_seq + 1 });
    await until(() => fake.calls.includes('task.room') && Object.keys(s.state().ui.commandReads ?? {}).length === 0);
    expect(s.state().ui.cockpit.tabs.map((t) => t.label)).toEqual(['mine']);
  });

  it('labels its tab with its CLI’s mark, as the daemon names it (task row 64)', async () => {
    const { s, calls, d } = rig(() => ({ taskId: '112', signIn: '', mark: '⬢' }));
    await typedInForm(s, d);
    entered(s, d);
    await until(() => calls.some((c) => c.method === 'task.attach'));
    expect(tabOf(s.state().ui.cockpit).label).toBe('⬢ #112');
  });

  it('refused, says why in the form and keeps your words', async () => {
    const { s, d } = rig(() => null);
    await typedInForm(s, d);
    entered(s, d);
    await until(() => s.state().ui.newPick?.refused !== undefined);
    expect([s.state().ui.newPick?.refused, s.state().ui.newPick?.opening, s.state().ui.newTask]).toEqual(['no codex on your PATH to open a room with — install it, then /room codex', undefined, 'fix the login']);
  });
});

// A daemon's answer lands after the click's frame is out, and a fresh home has nothing else to paint: the box sat on
// Briefy alone, the CLIs already in it, until a key or a resize (seen on a throwaway home, 2026-10-10; rows 64, 108, 111).
describe('+ on a home where nothing else moves (task row 116)', () => {
  const NAMED = [{ id: 'codex', models: [], name: 'Codex', mark: '⬢' }];

  it('asks for a frame once the CLIs are in', async () => {
    const { s } = rig(() => null);
    let frames = 0;
    openForm(s, () => { frames += 1; });
    await until(() => frames > 0);
    expect([frames, s.state().ui.newPick?.offers.map((o) => o.id)]).toEqual([1, ['gemini', 'codex']]);
  });

  // With no key for Briefy the chip starts on the first agent that can run (the capsule, 2026-10-13): drawn as the CLIs land.
  it('draws them on the real screen with no key after the click', async () => {
    const m = mount({ fronts: { ...frontList(), keys: [{ vendor: 'openai', name: 'OpenAI API key', state: 'none', source: '' }] }, answer: (method) => (method === 'room.clis' ? NAMED : null) });
    await settle();
    const strip = sent(m)[0] ?? '';
    click(m, strip.indexOf('+', strip.indexOf('│')), 0);
    await settle();
    expect(sent(m).some((row) => row.includes('⬢ Codex ⌄'))).toBe(true);
  });
});
