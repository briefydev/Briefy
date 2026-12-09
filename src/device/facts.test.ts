import { describe, expect, it } from 'vitest';
import { factsBetween, factSaid, screenOf } from './facts.js';
import { app, box } from './fixture.js';
const home = screenOf([app(), { role: 'heading', name: 'Home', box: box(84) }, { role: 'button', name: 'Alert', box: box(156) }]);
const add = screenOf([app(), { role: 'heading', name: 'Add', box: box(84) }, { role: 'textbox', name: 'Name', box: box(156) }, { role: 'keyboard', name: '', box: box(500) }]);
/** An alert on iOS: nothing else is listed while it is up. */
const alerted = screenOf([app(), { role: 'text', name: 'Heads up', box: box(395) }, { role: 'text', name: 'Rows are kept', box: box(427) }, { role: 'button', name: 'OK', box: box(467) }]);
/** …and on Android, a panel of its own. */
const panel = screenOf([{ role: 'application', name: 'Fixture', box: { x: 0, y: 0, w: 1080, h: 2340 } }, { role: 'heading', name: 'Home', box: box(84) }, { role: 'dialog', name: '', box: { x: 100, y: 900, w: 880, h: 500 } }, { role: 'text', name: 'Heads up', box: { x: 150, y: 950, w: 700, h: 60 } }, { role: 'button', name: 'OK', box: { x: 700, y: 1300, w: 200, h: 80 } }, { role: 'button', name: 'Elsewhere', box: box(2000) }]);

describe('screenOf', () => {
  it('names the app and the view, sees an alert in both shapes, and the keyboard', () => {
    expect(home).toMatchObject({ app: 'Fixture', view: 'Home', dialog: null, keyboard: false });
    expect(add).toMatchObject({ view: 'Add', keyboard: true });
    expect(alerted).toMatchObject({ view: 'Heads up', dialog: 'Heads up · Rows are kept · OK' });
    expect(panel).toMatchObject({ view: 'Home', dialog: 'Heads up · OK' });
    expect(screenOf([app(), { role: 'text', name: 'Only words', box: box(1) }]).view).toBe('Only words');
  });
});

describe('factsBetween · factSaid', () => {
  it('is the change between two reads and nothing else, each said in one line', () => {
    expect(factsBetween(null, home)).toEqual([{ kind: 'screen', data: { app: 'Fixture', view: 'Home' } }]);
    expect(factsBetween(home, home)).toEqual([]);
    expect(factsBetween(home, add)).toEqual([{ kind: 'screen', data: { app: 'Fixture', view: 'Add' } }, { kind: 'keyboard', data: { up: true } }]);
    expect(factsBetween(home, alerted)).toEqual([{ kind: 'screen', data: { app: 'Fixture', view: 'Heads up' } }, { kind: 'dialog', data: { open: true, text: 'Heads up · Rows are kept · OK' } }]);
    expect(factsBetween(alerted, home).map(factSaid)).toEqual(['screen → Fixture · Home', 'dialog closed']);
    expect(factSaid({ kind: 'idle', data: { ms: 320 } })).toBe('idle');
    expect(factSaid({ kind: 'count', data: { name: 'Save', n: 2 } })).toBe('count "Save" = 2');
    expect(factSaid({ kind: 'crash', data: { app: 'dev.x', text: 'the app crashed: EXC_CRASH (SIGABRT)' } })).toBe('crash: the app crashed: EXC_CRASH (SIGABRT)');
    expect(factSaid({ kind: 'console', data: { level: 'warn', text: 'slow' } })).toBe('console warn: slow');
    expect(factSaid({ kind: 'keyboard', data: { up: false } })).toBe('keyboard down');
  });
});
