import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { RunStep } from '../drive/plan.js';
import { NO_EYE, workerEye, type Eye } from './eye.js';
import { ADD, app, CANVAS, HOME, scripted, type Scripted } from './fixture.js';
import { openApp } from './hands.js';
import { DEVICE_WORDS } from './words.js';
import { driveGoal, type Outcome } from '../drive/drive.js';
import { createFlows } from '../drive/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { workerDrive } from '../drive/worker.js';
import { goalToolReply } from '../workers/browser-tool.js';

const device = { platform: 'ios' as const, udid: 'U', name: 'iPhone', screen: { w: 402, h: 874, scale: 3 } };
const opened = async (s: Scripted, eye: Eye = () => Promise.resolve(null)): Promise<{ readonly run: (steps: readonly RunStep[]) => Promise<Result<{ readonly done: number; readonly error: string }, string>>; readonly look: () => Promise<Result<{ readonly kept: { readonly lines: readonly string[] }; readonly where: string }, string>>; readonly facts: () => readonly string[] }> => {
  const hands = await openApp({ device, platform: s.platform, app: 'dev.fixture', eye, log: () => undefined });
  if (!hands.ok) throw new Error(hands.error);
  return hands.value;
};

describe('the device hands', () => {
  it('launches, settles on a still screen, reads the tree as refs and words, and runs a tap by ref and a type that replaces what the field holds', async () => {
    const s = scripted((st, p) => { if (p.y > 800) st.screen = ADD('old'); });
    const h = await opened(s);
    expect(s.acts).toEqual(['launch dev.fixture']);
    const look = await h.look();
    expect(look.ok && look.value.kept.lines).toEqual(['heading "Home"', 'text "No rows yet"', 'button "Alert" [e1]', 'element "Home" [e2]', 'element "Add" [e3]']);
    expect(look.ok && look.value.where).toBe('dev.fixture · Home');
    const ran = await h.run([{ step: 'tap', ref: 'e3' }, { step: 'wait', signal: 'screen', value: 'Add' }, { step: 'type', name: 'Name', text: 'Ada' }, { step: 'expect', fact: 'screen', value: 'Add' }, { step: 'expect', fact: 'keyboard', value: 'down' }]);
    expect(ran).toEqual({ ok: true, value: { done: 5, error: '' } });
    expect(s.acts.slice(1)).toEqual(['tap 201,834', 'tap 201,152', 'clear 3', 'text Ada']);
    expect(h.facts()).toEqual(['screen → Fixture · Home', 'idle', 'screen → Fixture · Add']);
  });

  it('refuses a stale ref after the screen moved, an element that is not there, a page step, and a wait that does not come — each said as the step', async () => {
    const s = scripted((st) => { st.screen = ADD(); });
    const h = await opened(s);
    await h.look();
    expect(await h.run([{ step: 'tap', ref: 'e1' }, { step: 'wait', signal: 'screen' }, { step: 'tap', ref: 'e1' }])).toEqual({ ok: true, value: { done: 2, error: 'step 3 tap: e1 is stale: the screen moved since' } });
    expect(await h.run([{ step: 'tap', ref: 'e9' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 tap: no element e9 on this screen' } });
    expect(await h.run([{ step: 'tap', name: 'Delete' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 tap: no element called "Delete" on this screen' } });
    expect(await h.run([{ step: 'click', ref: 'e1' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 click: not a step a phone runs' } });
    expect(await h.run([{ step: 'wait', signal: 'route' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 wait: not a step a phone runs' } });
    expect(await h.run([{ step: 'wait', signal: 'text', value: 'Saved', timeoutMs: 30 }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 wait: text Saved did not come within 30 ms' } });
    expect(await h.run([{ step: 'expect', fact: 'text', value: 'Saved' }])).toEqual({ ok: true, value: { done: 0, error: 'step 1 expect: expected text Saved, and it does not hold' } });
    expect(await h.run([{ step: 'expect', fact: 'count', value: 'Save', n: 1 }, { step: 'expect', fact: 'dialog', value: 'closed' }, { step: 'key', text: 'Enter' }, { step: 'swipe', dir: 'up' }, { step: 'swipe', name: 'Save', dir: 'left' }])).toEqual({ ok: true, value: { done: 5, error: '' } });
    expect(s.acts.slice(-3)).toEqual(['key Enter', 'swipe 437→146', 'swipe 224→224']);
  });

  it('puts the keyboard away to reach an element it covers, once', async () => {
    const s = scripted();
    s.screen = [...ADD('Ada'), { role: 'text', name: 'Fill both fields', box: { x: 24, y: 260, w: 354, h: 20 } }, { role: 'keyboard', name: '', box: { x: 0, y: 500, w: 402, h: 374 } }].filter((n) => n.name !== 'Save');
    const h = await opened(s);
    const covered = await h.run([{ step: 'tap', name: 'Save', role: 'button' }]);
    expect(covered).toEqual({ ok: true, value: { done: 0, error: 'step 1 tap: no element called "Save" on this screen' } });
    expect(s.acts.at(-1)).toBe('hide keyboard');
    const back = scripted();
    back.screen = [...ADD('Ada'), { role: 'keyboard', name: '', box: { x: 0, y: 500, w: 402, h: 374 } }];
    const shown = await opened(back);
    const found = await shown.run([{ step: 'tap', name: 'Save', role: 'button' }]);
    expect(found).toEqual({ ok: true, value: { done: 1, error: '' } });
  });

  it('asks the eye once on a screen with no named element, and says so when there is none; the eye\'s point is where the tap lands', async () => {
    const blind = scripted();
    blind.screen = CANVAS();
    const b = await opened(blind);
    expect(await b.run([{ step: 'tap', name: 'the circle' }])).toEqual({ ok: true, value: { done: 0, error: `step 1 tap: ${NO_EYE}` } });
    const asked: string[] = [];
    const sighted = scripted((st) => { st.screen = HOME(); });
    sighted.screen = CANVAS();
    const g = await opened(sighted, (what) => { asked.push(what); return Promise.resolve({ x: 201, y: 400 }); });
    expect(await g.run([{ step: 'tap', name: 'the circle' }, { step: 'wait', signal: 'screen', value: 'Home' }])).toEqual({ ok: true, value: { done: 2, error: '' } });
    expect(asked).toEqual(['the circle']);
    expect(sighted.acts).toEqual(['launch dev.fixture', 'tap 201,400']);
    const worker = workerDrive();
    const canvas = scripted();
    canvas.screen = CANVAS();
    const hands = await opened(canvas, workerEye(worker.zoom));
    const first = goalToolReply(await worker.run(async () => JSON.stringify(await hands.run([{ step: 'tap', name: 'the circle' }]))));
    expect(first.content.find((part) => part.type === 'image')).toEqual({ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' });
    const text = first.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n');
    expect(text).toContain('width 402 and height 874');
    expect(text).toContain('find "the circle"');
    expect(canvas.acts).toEqual(['launch dev.fixture']);
    const finished = await worker.answer('1', '{"x":201,"y":400}');
    expect(finished.content).toEqual([{ type: 'text', text: '{"ok":true,"value":{"done":1,"error":""}}' }]);
    expect(canvas.acts).toEqual(['launch dev.fixture', 'tap 201,400']);
  });

  it.each(['null', '{"x":-1,"y":20}', '{"x":402,"y":20}', '{"x":20,"y":874}', '{"x":"20","y":20}'])('does not tap a treeless screen when its worker cannot return a valid point: %s', async (answer) => {
    const canvas = scripted();
    canvas.screen = CANVAS();
    let looks = 0;
    const hands = await opened(canvas, workerEye(() => { looks += 1; return Promise.resolve(ok(answer)); }));
    expect(await hands.run([{ step: 'tap', name: 'the circle' }])).toEqual(ok({ done: 0, error: `step 1 tap: ${NO_EYE}` }));
    expect(canvas.acts).toEqual(['launch dev.fixture']);
    expect(looks).toBe(1);
  });

  it('ends the run with the crash line when the app is gone from the front, and navigates by URL', async () => {
    const s = scripted((st) => { st.screen = [app('SpringBoard')]; st.running = false; st.crash = 'the app crashed: EXC_CRASH (SIGABRT)'; });
    const h = await opened(s);
    const crashed = await h.run([{ step: 'tap', name: 'Add' }, { step: 'wait', signal: 'idle' }]);
    expect(crashed).toEqual(err('the app crashed: EXC_CRASH (SIGABRT)'));
    expect(h.facts().at(-1)).toBe('crash: the app crashed: EXC_CRASH (SIGABRT)');
    const t = scripted();
    const hands = await openApp({ device, platform: t.platform, app: 'dev.fixture', eye: () => Promise.resolve(null), log: () => undefined });
    expect(hands.ok && (await hands.value.navigate('dev.fixture://rows/1'))).toEqual({ ok: true, value: true });
    expect(t.acts).toEqual(['launch dev.fixture', 'open dev.fixture://rows/1']);
    const down = { ...scripted().platform, launch: () => Promise.resolve(err('no such app')) };
    expect(await openApp({ device, platform: down, app: 'dev.gone', eye: () => Promise.resolve(null), log: () => undefined })).toEqual(err('device: dev.gone did not launch — no such app'));
  });
});

it('ends a run before its next step once the goal is stopped, and that step counts as not sent', async () => {
  const stop = new AbortController(), s = scripted(() => { stop.abort(); });
  const h = await openApp({ device, platform: s.platform, app: 'dev.fixture', eye: () => Promise.resolve(null), signal: stop.signal, log: () => undefined });
  if (!h.ok) throw new Error(h.error);
  expect(await h.value.run([{ step: 'tap', name: 'Alert' }, { step: 'tap', name: 'Add' }])).toEqual(ok({ done: 1, error: 'step 2 tap: the goal was stopped before it', needsObservation: true }));
  expect(s.acts.filter((act) => act.startsWith('tap'))).toHaveLength(1);
});

describe('a picture a phone goal takes', () => {
  const PLAN = { steps: [{ step: 'expect', fact: 'screen', value: 'Home' }, { step: 'picture' }], note: 'the home screen is open' };
  const CHECKS_ONLY = { steps: [{ step: 'expect', fact: 'screen', value: 'Home' }] };
  type Goal = { readonly outcome: Outcome; readonly judged: readonly string[]; readonly prompts: readonly string[]; readonly captures: () => number };
  /** A goal on the scripted phone whose first `missed` captures fail; `again`: the same goal a second time. */
  const goalOn = async (o: { readonly missed: number; readonly pictures: string | undefined; readonly again?: boolean }): Promise<Goal> => {
    const judged: string[] = [], prompts: string[] = [];
    let captures = 0;
    const phone = scripted().platform;
    const platform = { ...phone, screenshot: () => { captures += 1; return captures <= o.missed ? Promise.resolve(err('the screen gave no picture')) : phone.screenshot(); } };
    const flows = createFlows();
    const goal = (): ReturnType<typeof driveGoal> => driveGoal({
      open: (id) => openApp({ device, platform, app: id, eye: () => Promise.resolve(null), pictures: o.pictures, log: () => undefined }),
      words: DEVICE_WORDS, flows, replay: null, sites: null, workflows: null,
      once: (prompt) => { prompts.push(prompt); return Promise.resolve(ok(JSON.stringify(prompts.length === 1 || o.again === true ? PLAN : CHECKS_ONLY))); },
      cheap: (prompt) => { judged.push(prompt); return Promise.resolve(ok('{"pass": true}')); },
      profile: () => 'full-auto', memory: () => [], card: () => Promise.resolve('allowed'), question: () => Promise.resolve(''), spent: () => 0, log: () => undefined,
    }, { goal: 'show me the home screen', start: 'dev.fixture', kind: 'do', mode: 'browse' });
    if (o.again === true) await goal();
    const got = await goal();
    if (!got.ok) throw new Error(got.error);
    return { outcome: got.value, judged, prompts, captures: () => captures };
  };

  it('is handed over with the answer as a file in the asker’s own folder, told to the validator, and planned afresh each time', async () => {
    const pictures = join(await tempDir(), 'asker');
    const g = await goalOn({ missed: 0, pictures, again: true });
    expect([g.outcome.done, g.outcome.note, g.outcome.pictures?.length, g.prompts.length]).toEqual([true, 'the home screen is open', 1, 2]);
    const file = g.outcome.pictures?.[0] ?? '';
    expect([dirname(file), await readFile(file, 'utf8'), (await stat(file)).mode & 0o777]).toEqual([pictures, 'png', 0o600]);
    expect(g.judged.at(-1)).toContain(`a picture of the screen was taken → ${file}`);
    expect(g.prompts[0]).toContain('picture {}');
  });

  it('is asked for once more when the phone gave none, then the goal stops: no other plan ends it done without one', async () => {
    const pictures = await tempDir();
    const late = await goalOn({ missed: 1, pictures });
    expect([late.outcome.done, late.outcome.pictures?.length, late.captures()]).toEqual([true, 1, 2]);
    const never = await goalOn({ missed: 2, pictures });
    expect([never.outcome.done, never.outcome.pictures, never.captures(), never.prompts.length]).toEqual([false, undefined, 2, 1]);
    expect(never.outcome.why).toContain('picture: the screen gave no picture');
    const nowhere = await goalOn({ missed: 0, pictures: undefined });
    expect([nowhere.outcome.done, nowhere.captures()]).toEqual([false, 0]);
    expect(nowhere.outcome.why).toContain('picture: this caller has no folder for a picture');
  });
});
