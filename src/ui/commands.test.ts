// Enter and Tab over a popup (M17 17.1, 31.2a). A folder row is a whole command — `/repo add <path>` — and
// completing it wrote the very text the popup matches on, so Enter completed forever and `+ add a folder` could
// never adopt one: the picker had no key that closed it but Esc (found by hand on the floor, R27).
import { describe, expect, it } from 'vitest';
import { createSubmit } from './commands.js';
import { popupOf } from './derive.js';
import { emptyEditor, reduceEditor, type Editor } from './editor.js';
import type { Popup } from './menu.js';
import { EMPTY_COMPLETE } from './screen-fixture.js';

const rig = (popup: Popup, text: string) => {
  const ref = { current: reduceEditor(emptyEditor(), { type: 'set', text }) };
  const ran: string[] = [];
  const submit = createSubmit({
    editor: { ref, update: (f: (e: Editor) => Editor) => { ref.current = f(ref.current); } },
    popup,
    run: (line) => ran.push(line),
  });
  return { ref, ran, submit };
};

const folders = (path: string): Popup => ({ kind: 'folders', index: 0, items: [{ label: 'x', help: path, hint: 'a repo', insert: `/repo add ${path}` }] });

describe('the composer over a popup', () => {
  it('a secret is sent instead of completing a stale popup, and never enters history', () => {
    const ref = { current: reduceEditor(emptyEditor(), { type: 'set', text: '/synthetic-secret' }) };
    const ran: string[] = [];
    const submit = createSubmit({ editor: { ref, update: (f) => { ref.current = f(ref.current); } }, popup: folders('/tmp/x'), secret: () => true, run: (text) => ran.push(text) });
    submit.submit();
    expect(ran).toEqual(['/synthetic-secret']);
    expect(ref.current.text).toBe('');
    expect(ref.current.history).toEqual([]);
  });
  it('runs the folder row on Enter and leaves the draft empty', () => {
    const { ref, ran, submit } = rig(folders('/tmp/x'), '/repo add ');
    submit.submit();
    expect(ran).toEqual(['/repo add /tmp/x']);
    expect(ref.current.text).toBe('');
  });

  it('runs the row the arrows landed on, not the first', () => {
    const popup: Popup = { kind: 'folders', index: 1, items: [
      { label: 'a', help: '/tmp/a', hint: 'a repo', insert: '/repo add /tmp/a' },
      { label: 'b', help: '/tmp/b', hint: 'a repo', insert: '/repo add /tmp/b' },
    ] };
    const { ran, submit } = rig(popup, '/repo add /tmp/');
    submit.submit();
    expect(ran).toEqual(['/repo add /tmp/b']);
  });

  it('still only types the folder on Tab, so the path can be edited before it runs', () => {
    const { ref, ran, submit } = rig(folders('/tmp/x'), '/repo add ');
    submit.complete();
    expect(ran).toEqual([]);
    expect(ref.current.text).toBe('/repo add /tmp/x');
  });

  it('sends the draft when no popup is open', () => {
    const { ref, ran, submit } = rig(null, 'add a test');
    submit.submit();
    expect(ran).toEqual(['add a test']);
    expect(ref.current.text).toBe('');
  });
});

/** The list the composer really opens over a `!` line, with the lines run before it, newest last. */
const shellList = (text: string, history: readonly string[], menuIndex = 0): Popup => popupOf({
  focus: 'input', editor: { ...reduceEditor(emptyEditor(), { type: 'set', text }), history }, menuIndex, files: [], commands: [], deck: { open: false, rows: [] }, folders: [], search: null,
  complete: EMPTY_COMPLETE,
});

describe('a `!` line with older lines that contain it', () => {
  it.each([
    ['one', ['!git push --force']],
    ['two', ['!git push --force', '!git push --tags']],
    ['a listful', ['!git push --force', '!git push --tags', '!git push origin main', '!git push -u origin fix']],
  ])('Enter runs the line you typed over %s of them', (_count, history) => {
    const { ref, ran, submit } = rig(shellList('!git push', history), '!git push');
    submit.submit();
    expect(ran).toEqual(['!git push']);
    expect(ref.current.text).toBe('');
  });

  it('Tab still takes the newest of them into the draft and runs nothing', () => {
    const tabbed = rig(shellList('!np', ['!npm run lint', '!npm test']), '!np');
    tabbed.submit.complete();
    expect([tabbed.ran, tabbed.ref.current.text]).toEqual([[], '!npm test']);
  });

  it('Enter runs an older one once the arrows are on it, and Tab takes that one', () => {
    const second = shellList('!np', ['!npm run lint', '!npm test'], 2);
    const entered = rig(second, '!np');
    entered.submit.submit();
    expect(entered.ran).toEqual(['!npm run lint']);
    const tabbed = rig(second, '!np');
    tabbed.submit.complete();
    expect(tabbed.ref.current.text).toBe('!npm run lint');
  });

  it('opens no list over a line ↑ brought back until it is edited, so the next ↑ reaches the line before it', () => {
    const history = ['!npm test -- a', '/status', '!npm test'];
    const over = (editor: Editor): Popup => popupOf({ focus: 'input', editor, menuIndex: 0, files: [], commands: [], deck: { open: false, rows: [] }, folders: [], search: null, complete: EMPTY_COMPLETE });
    const last = reduceEditor({ ...emptyEditor(), history }, { type: 'up' });
    const before = reduceEditor(last, { type: 'up' });
    expect([last.text, over(last), before.text, over(before)]).toEqual(['!npm test', null, '/status', null]);
    expect(over(reduceEditor(before, { type: 'backspace' }))?.kind).toBe('menu');
  });

  it('opens no list for a line that is only itself again', () => {
    expect(shellList('!npm test', ['!npm test'])).toBeNull();
  });

  it('^R still runs the line it found', () => {
    const { ran, submit } = rig({ kind: 'history', items: ['!git push --force'], index: 0, query: 'push' }, '');
    submit.submit();
    expect(ran).toEqual(['!git push --force']);
  });
});
