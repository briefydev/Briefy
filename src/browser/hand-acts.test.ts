import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { paths } from '../core/paths.js';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { err, ok, type Result } from '../core/result.js';
import { dropAct, pasteAct, pointerAct, uploadAct, type Debug } from './hand-acts.js';
import { chordOf, keysAct } from './hand-keys.js';
import { runHand, type HandDeps } from './hand-run.js';
import { handSaid, handStep, type HandStep } from './hand-steps.js';
import { CDP_DOMAINS } from './protocol.js';
import { onHost } from '../workers/jail-fixture.js';
import { onStand } from '../evals/browser-stand.js';
import { onOwnChrome } from '../evals/own-stand.js';
import { e150Cases } from '../evals/shared/browser-hands/cases.js';
import { serveFixture } from '../evals/shared/browser-hands/pages.js';
import { earFor } from '../../extension/heard.js';

type Sent = { readonly method: string; readonly params: Record<string, unknown>; readonly wait?: string };
/** A debugger that keeps every command and answers from a table: a method's answer, and an event for a wait. */
const recorder = (o: { readonly results?: Record<string, Record<string, unknown>>; readonly events?: Record<string, Record<string, unknown> | null> } = {}): { readonly debug: Debug; readonly sent: Sent[] } => {
  const sent: Sent[] = [];
  const debug: Debug = (method, params = {}, wait) => {
    sent.push({ method, params, ...(wait === undefined ? {} : { wait: wait.event }) });
    const answer: Result<{ readonly result: Record<string, unknown>; readonly event: Record<string, unknown> | null }, string> = ok({ result: o.results?.[method] ?? {}, event: wait === undefined ? null : (o.events?.[wait.event] ?? null) });
    return Promise.resolve(answer);
  };
  return { debug, sent };
};
/** Hands no act here may use. */
const UNASKED: Pick<HandDeps, 'code' | 'find' | 'picture' | 'shown'> = { shown: () => Promise.resolve({ w: 800, h: 600 }), find: () => Promise.reject(new Error('nothing is looked for')), code: () => Promise.reject(new Error('no code is run')), picture: () => Promise.reject(new Error('no picture is asked for')) };
/** Every command of a pointer carried from one of the page's own draggables, the browser handing its drag over (`events`) or not. */
const fromDraggable = async (events: Record<string, Record<string, unknown> | null>): Promise<readonly Sent[]> => {
  const r = recorder({ results: { 'Runtime.evaluate': { result: { value: true } } }, events });
  await pointerAct(r.debug, [{ x: 0, y: 0 }, { x: 50, y: 50 }], { button: 'left', count: 1 });
  return r.sent;
};
const types = (sent: readonly Sent[]): string[] => sent.map((s) => `${s.method}${typeof s.params['type'] === 'string' ? `:${s.params['type']}` : ''}`);

// E150's groups on an actual page, with trusted events, a download on disk and the fields of a dialog: what the
// debugger recorder below cannot prove.
onHost.each([
  { backend: 'extension', run: () => onStand('e150', serveFixture, e150Cases) },
  { backend: 'own Chrome', run: () => onOwnChrome('e150', serveFixture, e150Cases) },
])('E150 upload/drop/paste, pointer, trusted keys/code, tabs/files and dialog fields on $backend', async ({ run }) => {
  const groups = await run();
  expect(groups.flatMap((g) => g.samples.map((s) => [s.caseId, s.ok, s.metrics.checks, s.metrics.passed]))).toEqual([
    ['e150-files-in', true, 6, 6],
    ['e150-pointer', true, 6, 6],
    ['e150-keys-code', true, 4, 4],
    ['e150-tabs-files', true, 6, 6],
    ['e150-dialog-field', true, 2, 2],
  ]);
}, 120_000);

// 2026-10-27 23:11: main's full run and a gate's ran E150 at once, and one run's clean-up took the other's download out
// of the shared Downloads ("the file the page saved is in Downloads: "). Each run saves under a name of its own.
it('gives each run its own download name, so two runs at once never take each other’s file', () => {
  const name = (): string => spawnSync(process.execPath, ['-e', `import('${join(import.meta.dirname, '../evals/shared/browser-hands/pages.ts')}').then((m) => console.log(m.INVOICE))`], { encoding: 'utf8' }).stdout.trim();
  const [a, b] = [name(), name()];
  expect(a).toMatch(/^briefy-e150-invoice-.+\.txt$/u);
  expect(a).not.toBe(b);
});

describe('the browser\'s own hands', () => {
  it('clicks, double-clicks and right-clicks for real at one point, and drags or draws along a path with the button held', async () => {
    const one = recorder();
    await pointerAct(one.debug, [{ x: 10, y: 20 }], { button: 'right', count: 2 });
    expect(types(one.sent)).toEqual(['Input.dispatchMouseEvent:mouseMoved', 'Input.dispatchMouseEvent:mousePressed', 'Input.dispatchMouseEvent:mouseReleased', 'Input.dispatchMouseEvent:mousePressed', 'Input.dispatchMouseEvent:mouseReleased']);
    expect(one.sent.slice(1).map((s) => [s.params['button'], s.params['clickCount']])).toEqual([['right', 1], ['right', 1], ['right', 2], ['right', 2]]);
    const stroke = recorder();
    await pointerAct(stroke.debug, [{ x: 0, y: 0 }, { x: 100, y: 0 }], { button: 'left', count: 1 });
    const moves = stroke.sent.filter((s) => s.params['type'] === 'mouseMoved').slice(1);
    // Carried there in steps a hand takes, the button held all the way, let go at the end.
    expect(moves.length).toBeGreaterThan(5);
    expect(moves.every((m) => m.params['buttons'] === 1)).toBe(true);
    expect(stroke.sent.at(-1)?.params).toMatchObject({ type: 'mouseReleased', x: 100, y: 0 });
  });

  it('drags the page\'s own draggable as the browser drags it: taken up, carried over, dropped', async () => {
    const t = types(await fromDraggable({ 'Input.dragIntercepted': { data: { items: [], dragOperationsMask: 1 } } }));
    expect(t).toContain('Input.setInterceptDrags');
    expect(t).toContain('Input.dispatchDragEvent:drop');
    expect(t.at(-1)).toBe('Input.setInterceptDrags');
  });

  it('ends a drag the browser did not hand over in time, so the page still hears the pointer after it', async () => {
    const sent = await fromDraggable({});
    const t = types(sent);
    // Still carried with the button held: what a page with no drag of its own answers to.
    expect(t.filter((x) => x === 'Input.dispatchMouseEvent:mouseMoved').length).toBeGreaterThan(2);
    // The interception stays on until the pointer is let go, so a late drag is the browser's to end, and is ended.
    expect(sent.filter((s) => s.method === 'Input.setInterceptDrags').map((s) => s.params['enabled'])).toEqual([true, false]);
    expect(t.slice(-3)).toEqual(['Input.dispatchMouseEvent:mouseReleased', 'Input.dispatchDragEvent:dragCancel', 'Input.setInterceptDrags']);
  });

  it('says a drag that did not take, never as a drag that did: one begun too late, and one never begun', async () => {
    const path = [{ x: 0, y: 0 }, { x: 50, y: 50 }];
    const dragging = async (begins: (waited: { readonly ms: number }) => boolean): Promise<Result<string, string>> => {
      const { debug } = recorder({ results: { 'Runtime.evaluate': { result: { value: true } } } });
      return pointerAct(async (method, params, wait) => {
        const said = await debug(method, params, wait);
        return said.ok && wait !== undefined && begins(wait) ? ok({ ...said.value, event: { data: { items: [] } } }) : said;
      }, path, { button: 'left', count: 1 });
    };
    // Taken up in the wait it is given: a drag, with nothing to say.
    expect(await dragging((w) => w.ms > 0)).toEqual(ok(''));
    // Begun only as the pointer was carried on: cancelled, so the step failed and the planner is told.
    expect(await dragging((w) => w.ms === 0)).toEqual(err('the browser began the drag too late, so it was cancelled and nothing was dropped'));
    // Never begun: a page that follows the pointer may have taken it, so what happened is said and the screen decides.
    const none = await dragging(() => false);
    expect(none.ok && none.value).toMatch(/^the browser began no drag of its own there: the pointer was carried along/u);
    // A stroke on nothing draggable is the pointer's alone, as before.
    expect(await pointerAct(recorder().debug, path, { button: 'left', count: 1 })).toEqual(ok(''));
  });

  it('gives an event a command leads to its whole wait from the command\'s answer, however slow the command', async () => {
    vi.useFakeTimers();
    try {
      let hear: (event: string) => void = () => undefined;
      let stopped = 0;
      const ear = earFor<string>((h) => { hear = h; return () => { stopped += 1; }; });
      // The command takes longer than the event's wait, which has not begun.
      await vi.advanceTimersByTimeAsync(1000);
      const event = ear.within(400);
      await vi.advanceTimersByTimeAsync(399);
      hear('taken up');
      expect(await event).toBe('taken up');
      expect(stopped).toBe(1);
      // One heard before the answer is kept for it.
      const early = earFor<string>((h) => { h('early'); return () => { stopped += 1; }; });
      expect(await early.within(0)).toBe('early');
      // None in time is null, and a command that failed stops the listening.
      const none = earFor<string>(() => () => { stopped += 1; });
      const late = none.within(400);
      await vi.advanceTimersByTimeAsync(400);
      expect(await late).toBeNull();
      earFor<string>(() => () => { stopped += 1; }).end();
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts files into the picker a press opens, by the node it opened for, and says when none opened', async () => {
    const r = recorder({ events: { 'Page.fileChooserOpened': { backendNodeId: 42, mode: 'selectSingle' } } });
    const took = await uploadAct(r.debug, { x: 5, y: 5 }, ['/tmp/cv.pdf']);
    expect(took).toEqual(ok('the file picker took cv.pdf'));
    expect(r.sent.find((s) => s.method === 'DOM.setFileInputFiles')?.params).toEqual({ files: ['/tmp/cv.pdf'], backendNodeId: 42 });
    expect(r.sent.find((s) => s.wait !== undefined)).toMatchObject({ method: 'Input.dispatchMouseEvent', wait: 'Page.fileChooserOpened' });
    expect(r.sent.at(-1)?.params).toEqual({ enabled: false });
    const none = await uploadAct(recorder().debug, { x: 5, y: 5 }, ['/tmp/cv.pdf']);
    expect(none.ok ? '' : none.error).toMatch(/^no file picker opened there/u);
    const two = await uploadAct(r.debug, { x: 5, y: 5 }, ['/tmp/a.png', '/tmp/b.png']);
    expect(two.ok ? '' : two.error).toBe('that picker takes one file, and 2 were given');
  });

  it('drops files as from the desktop, and pastes text where the page leaves the paste alone', async () => {
    const d = recorder();
    await dropAct(d.debug, { x: 1, y: 2 }, ['/tmp/a.png']);
    expect(types(d.sent)).toEqual(['Input.dispatchDragEvent:dragEnter', 'Input.dispatchDragEvent:dragOver', 'Input.dispatchDragEvent:drop']);
    expect(d.sent[2]?.params['data']).toMatchObject({ files: ['/tmp/a.png'] });
    const left = recorder({ results: { 'Runtime.evaluate': { result: { value: 'left' } } } });
    await pasteAct(left.debug, { text: 'hello', files: [] });
    expect(left.sent.map((s) => s.method)).toEqual(['Runtime.evaluate', 'Input.insertText']);
    const taken = recorder({ results: { 'Runtime.evaluate': { result: { value: 'taken' } } } });
    expect(await pasteAct(taken.debug, { text: '', files: [{ name: 'a.png', type: 'image/png', base64: 'AA==' }] })).toEqual(ok('pasted a.png'));
    expect(taken.sent.map((s) => s.method)).toEqual(['Runtime.evaluate']);
  });

  it('presses real keys: a chord\'s modifiers as flags, mod as the platform\'s command key, a character typed', async () => {
    expect(chordOf('ctrl+shift+k', { mac: false })).toEqual(ok({ modifiers: 10, key: { key: 'k', code: 'KeyK', keyCode: 75, text: 'k' } }));
    expect(chordOf('mod+z', { mac: true }).ok && chordOf('mod+z', { mac: true })).toMatchObject({ value: { modifiers: 4 } });
    expect(chordOf('mod+z', { mac: false })).toMatchObject({ value: { modifiers: 2 } });
    expect(chordOf('hyper+x', { mac: true }).ok).toBe(false);
    const r = recorder();
    await keysAct(r.debug, 'ArrowDown', { times: 2, mac: true });
    expect(types(r.sent)).toEqual(['Input.dispatchKeyEvent:rawKeyDown', 'Input.dispatchKeyEvent:keyUp', 'Input.dispatchKeyEvent:rawKeyDown', 'Input.dispatchKeyEvent:keyUp']);
    const a = recorder();
    await keysAct(a.debug, 'a', { times: 1, mac: true });
    expect(a.sent[0]?.params).toMatchObject({ type: 'keyDown', text: 'a' });
    const undo = recorder();
    await keysAct(undo.debug, 'mod+z', { times: 1, mac: true });
    expect(undo.sent[0]?.params).toMatchObject({ type: 'rawKeyDown', modifiers: 4 });
  });

  it('sends the editing command with a chord on a Mac, where the key alone edits nothing', async () => {
    const commands = async (text: string, o: { readonly mac: boolean }): Promise<readonly unknown[]> => {
      const r = recorder();
      await keysAct(r.debug, text, { times: 1, ...o });
      return r.sent.map((s) => s.params['commands']);
    };
    expect(await Promise.all(['mod+a', 'mod+z', 'mod+shift+z', 'ctrl+a', 'mod+k', 'a'].map((text) => commands(text, { mac: true })))).toEqual([[['selectAll'], undefined], [['undo'], undefined], [['redo'], undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
    // A caret moved or a word deleted, by the chords a Mac gives them; Home, End and Control's chords keep their own meaning.
    const edits = ['mod+ArrowLeft', 'mod+shift+ArrowRight', 'alt+ArrowLeft', 'alt+shift+ArrowRight', 'alt+ArrowUp', 'ArrowLeft', 'shift+ArrowDown', 'Backspace', 'alt+Backspace', 'mod+Backspace', 'Delete', 'alt+Delete'];
    expect(await Promise.all(edits.map(async (text) => (await commands(text, { mac: true }))[0]))).toEqual([
      ['moveToLeftEndOfLine'], ['moveToRightEndOfLineAndModifySelection'], ['moveWordLeft'], ['moveWordRightAndModifySelection'], ['moveBackward', 'moveToBeginningOfParagraph'], ['moveLeft'],
      ['moveDownAndModifySelection'], ['deleteBackward'], ['deleteWordBackward'], ['deleteToBeginningOfLine'], ['deleteForward'], ['deleteWordForward'],
    ]);
    expect(await Promise.all(['Home', 'End', 'shift+End', 'PageDown', 'ctrl+ArrowLeft', 'ctrl+alt+Backspace', 'mod+alt+ArrowLeft'].map(async (text) => (await commands(text, { mac: true }))[0]))).toEqual(Array.from({ length: 7 }, () => undefined));
    // Off a Mac the browser makes the edit itself: the same keys go with no command.
    expect(await Promise.all(['mod+a', ...edits].map(async (text) => commands(text, { mac: false })))).toEqual(Array.from({ length: edits.length + 1 }, () => [undefined, undefined]));
  });

  it('finds a point on an element\'s box as it is now — scrolled into view first — and checks the files are on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-hands-'));
    const cv = join(dir, 'cv.pdf');
    await writeFile(cv, 'pdf');
    const r = recorder({ events: { 'Page.fileChooserOpened': { backendNodeId: 7, mode: 'selectSingle' } } });
    let scrolled = 0;
    const readRefs: string[] = [];
    const deps: HandDeps = {
      debug: r.debug,
      boxes: (ref) => {
        readRefs.push(ref);
        return Promise.resolve(ok({ refs: [{ ref: 'e3', box: scrolled === 0 ? { x: 0, y: 900, w: 100, h: 40 } : { x: 0, y: 100, w: 100, h: 40 } }], view: { w: 800, h: 600 } }));
      },
      scroll: () => { scrolled += 1; return Promise.resolve(); },
      mac: true,
      ...UNASKED,
    };
    expect(await runHand(deps, { step: 'upload', ref: 'e3', files: [cv] })).toEqual(ok('the file picker took cv.pdf'));
    expect(scrolled).toBe(1);
    expect(readRefs).toEqual(['e3', 'e3']);
    expect(r.sent.find((s) => s.params['type'] === 'mousePressed')?.params).toMatchObject({ x: 50, y: 120 });
    const missing = await runHand(deps, { step: 'upload', ref: 'e3', files: [join(dir, 'nope.pdf')] });
    expect(missing.ok ? '' : missing.error).toMatch(/nope\.pdf: no such file$/u);
    const relative = await runHand(deps, { step: 'drop', ref: 'e3', files: ['cv.pdf'] });
    expect(relative.ok ? '' : relative.error).toBe('cv.pdf: a file is named by its full path');
    const stale = await runHand(deps, { step: 'drag', ref: 'e9', to: { x: 1, y: 1 } });
    expect(stale.ok ? '' : stale.error).toBe('e9 is stale: the page no longer has it');
  });

  it('presses nothing at a point outside the shown part of the page and says how large that part is, but lets a drag end there', async () => {
    const r = recorder();
    const deps: HandDeps = { debug: r.debug, boxes: () => Promise.reject(new Error('no box is asked for')), scroll: () => Promise.resolve(), mac: true, ...UNASKED, shown: () => Promise.resolve({ w: 756, h: 356 }) };
    const low = { x: 174, y: 405 };
    const steps: readonly HandStep[] = [{ step: 'pointer', path: [low] }, { step: 'drag', ...low, to: { x: 174, y: 100 } }, { step: 'paste', ...low, text: 'a' }];
    for (const step of steps) {
      const got = await runHand(deps, step);
      expect(got.ok ? '' : got.error).toMatch(/^the point 174,405 is outside the shown part of the page, which is 756 wide and 356 high, so nothing was sent\./u);
    }
    expect(r.sent).toEqual([]);
    expect((await runHand(deps, { step: 'drag', x: 174, y: 355, to: low })).ok).toBe(true);
    expect(r.sent.at(-1)?.params).toMatchObject({ type: 'mouseReleased', ...low });
  });

  it('never reads into a page what the jail keeps from a worker: Briefy\'s own home, a key, a login, your documents — not through a link either', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-hands-'));
    await mkdir(paths.home, { recursive: true });
    const key = join(paths.home, 'secrets.key');
    await writeFile(key, 'sealed');
    const link = join(dir, 'harmless.pdf');
    await symlink(key, link);
    // Refused before a box is asked for or a byte is read: nothing reaches the page.
    const r = recorder();
    const deps: HandDeps = { debug: r.debug, boxes: () => Promise.reject(new Error('no box is asked for')), scroll: () => Promise.resolve(), mac: true, ...UNASKED };
    for (const files of [[key], [link], [join('~', '.ssh', 'id_rsa')], [join('~', '.aws', 'credentials')], [join('~', 'Documents', 'tax.pdf')]]) {
      const got = await runHand(deps, { step: 'upload', ref: 'e3', files });
      expect(got.ok ? '' : got.error).toMatch(/: the jail keeps it from every worker, and Briefy reads none of those into a page — attach it by hand$/u);
      const pasted = await runHand(deps, { step: 'paste', files });
      expect(pasted.ok).toBe(false);
    }
    // …nor by a name in another case, which a case-blind disk opens all the same (macOS): refused, or not there.
    const shouted = join(dirname(paths.home), basename(paths.home).toUpperCase(), 'secrets.key');
    for (const step of ['upload', 'paste'] as const) expect((await runHand(deps, { step, ref: 'e3', files: [shouted] })).ok).toBe(false);
    expect(r.sent).toEqual([]);
  });

  it('parses every hand the planner may write, says each in a line, and the extension passes the same domains', () => {
    const steps = [
      { step: 'pointer', path: [{ ref: 'e1', dx: 0.1 }, { x: 5, y: 6 }], button: 'right' },
      { step: 'drag', ref: 'e4', to: { ref: 'e9' } },
      { step: 'upload', ref: 'e7', files: ['/Users/a/cv.pdf'] },
      { step: 'paste', text: 'hi' },
      { step: 'keys', text: 'mod+z', times: 3 },
      { step: 'wheel', ref: 'e2', deltaY: 300 },
      { step: 'code', js: 'return 1' },
    ].map((s) => handStep.parse(s));
    expect(steps.map(handSaid)).toEqual(['right e1 → 5,6', 'e4 → e9', 'e7 cv.pdf', 'focus "hi"', 'mod+z ×3', 'e2 0,300', 'of 8 characters, run in the page']);
    expect(handStep.safeParse({ step: 'upload', ref: 'e7', files: [] }).success).toBe(false);
    const ext = readFileSync(join(import.meta.dirname, '../../extension/debug.ts'), 'utf8');
    expect(ext).toContain(`DOMAINS: readonly string[] = [${CDP_DOMAINS.map((d) => `'${d}'`).join(', ')}]`);
  });
});
