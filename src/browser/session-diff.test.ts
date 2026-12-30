import { describe, expect, it } from 'vitest';
import { diffSaid, diffSessions } from './session-diff.js';
import { readSession, type Moment, type Session } from './session-read.js';
import { browsed, factEvent } from './recording-fixture.js';

const moment = (over: Partial<Moment> = {}): Moment => ({ step: null, print: null, route: '/list', lines: ['List', 'New item Add'], console: [], network: [], shot: null, settled: true, ...over });
const session = (moments: readonly Moment[]): Session => ({ href: 'http://127.0.0.1:5173/list', viewport: { w: 1280, h: 720 }, moments, hash: 'h' });
const add: Moment['step'] = { step: 'click', name: 'Add', role: 'button' };

describe('two sessions compared (T7)', () => {
  it('finds nothing between a recording and a replay that match', () => {
    const a = session([moment(), moment({ step: add, lines: ['List', 'New item Add', 'Buy milk'] })]);
    expect(diffSessions(a, a)).toEqual([]);
  });

  it('says a changed label once, at the first step it was seen, paired with the line it became', () => {
    const recorded = session([moment(), moment({ step: add, lines: ['List', 'New item Add', 'Buy milk'] })]);
    const replayed = session([moment({ lines: ['Todo list', 'New item Add'] }), moment({ step: add, lines: ['Todo list', 'New item Add', 'Buy milk'] })]);
    expect(diffSessions(recorded, replayed)).toEqual([{ at: 0, kind: 'dom', before: 'List', after: 'Todo list' }]);
    expect(diffSaid({ at: 0, kind: 'dom', before: 'List', after: 'Todo list' })).toBe('step 0 dom: − List + Todo list');
  });

  it('says a line gone alone when nothing new is like it, and a new line alone', () => {
    const recorded = session([moment({ lines: ['List', 'Welcome back', 'New item Add'] })]);
    const replayed = session([moment({ lines: ['List', 'New item Add', 'Beta'] })]);
    expect(diffSessions(recorded, replayed)).toEqual([{ at: 0, kind: 'dom', before: 'Welcome back', after: '' }, { at: 0, kind: 'dom', before: '', after: 'Beta' }]);
    expect(diffSaid({ at: 0, kind: 'dom', before: 'Welcome back', after: '' })).toBe('step 0 dom: − Welcome back');
  });

  it('reads a console line recorded before its count was sent as the same line replayed with it', () => {
    const logged = (data: object): Session => { const events = [...browsed()]; events.splice(3, 0, factEvent({ kind: 'console', data: { level: 'error', ...data } })); return readSession(events); };
    const recorded = logged({ text: 'x'.repeat(200) });
    // The fixture's own warning stands in the last moment; the spliced error in the first.
    expect(recorded.moments.flatMap((m) => m.console)).toEqual([`error: ${'x'.repeat(200)}`, 'warn: saved twice']);
    expect(diffSessions(recorded, logged({ text: 'x'.repeat(200), cut: 100 }))).toEqual([]);
    // Other words are still a difference.
    expect(diffSessions(recorded, logged({ text: 'y'.repeat(200), cut: 100 })).map((d) => d.kind)).toEqual(['console']);
  });

  it('says how much the page cut from a new console line, and compares the line as recorded', () => {
    const logged = (...data: object[]): Session => { const events = [...browsed()]; events.splice(3, 0, ...data.map((d) => factEvent({ kind: 'console', data: { level: 'error', ...d } }))); return readSession(events); };
    const recorded = logged({ text: 'x'.repeat(200) }), line = `error: ${'y'.repeat(200)}`;
    expect(recorded.moments.map((m) => m.consoleCut)).toEqual(recorded.moments.map(() => undefined));
    // The same line heard twice with two counts: one diff, with the first count.
    const diffs = diffSessions(recorded, logged({ text: 'y'.repeat(200), cut: 100 }, { text: 'y'.repeat(200), cut: 7 }));
    expect(diffs).toEqual([{ at: 0, kind: 'console', before: '', after: line, cut: 100 }]);
    expect(diffs.map(diffSaid)).toEqual([`step 0 console: + ${line}… (+100 characters)`]);
    expect(diffSaid({ at: 0, kind: 'console', before: '', after: 'error: short' })).toBe('step 0 console: + error: short');
  });

  it('says a route that moved, a console error that is new, a request answered otherwise — and not what the recording already had', () => {
    const settings: Moment['step'] = { step: 'click', name: 'Settings', role: 'link' };
    const recorded = session([moment({ console: ['warn: old news'] }), moment({ step: settings, route: '/list/settings', lines: ['List', 'Settings'], network: ['GET /api/prefs → 200'] })]);
    const replayed = session([moment({ console: ['warn: old news'] }), moment({ step: settings, route: '/list/preferences', lines: ['List', 'Settings'], console: ['error: boom', 'warn: old news'], network: ['GET /api/prefs → 500', 'GET /api/new → 404', 'GET /api/fine → 200'] })]);
    expect(diffSessions(recorded, replayed)).toEqual([
      { at: 1, kind: 'route', before: '/list/settings', after: '/list/preferences' },
      { at: 1, kind: 'console', before: '', after: 'error: boom' },
      { at: 1, kind: 'network', before: 'GET /api/prefs → 200', after: 'GET /api/prefs → 500' },
      { at: 1, kind: 'network', before: '', after: 'GET /api/new → 404' },
    ]);
  });

  it('compares the lines only where both sides had settled: a person who clicked on before the page answered is not held to what they saw', () => {
    const recorded = session([moment(), moment({ step: add, lines: ['List', 'New item Add'], settled: false })]);
    const replayed = session([moment(), moment({ step: add, lines: ['List', 'New item Add', 'Buy milk'], route: '/list/x' })]);
    expect(diffSessions(recorded, replayed)).toEqual([{ at: 1, kind: 'route', before: '/list', after: '/list/x' }]);
  });

  it('compares only the moments both have: a replay that stopped short says nothing of the rest', () => {
    const recorded = session([moment(), moment({ step: add, lines: ['List', 'New item Add', 'Buy milk'] }), moment({ step: add, lines: ['Gone'] })]);
    const replayed = session([moment(), moment({ step: add, lines: ['List', 'New item Add', 'Buy milk'] })]);
    expect(diffSessions(recorded, replayed)).toEqual([]);
  });
});
