import { describe, expect, it } from 'vitest';
import { browsed, click, factEvent, ID, input, meta, mutation, snapshot } from './recording-fixture.js';
import { pathOf, readSession, stepsOf } from './session-read.js';

describe('a recording read as a test (T7)', () => {
  it('turns the user\'s inputs into steps by their words, and keeps what each left: the lines, the route, the facts, the picture', () => {
    const s = readSession(browsed());
    expect(s.href).toBe('http://127.0.0.1:5173/list');
    expect(s.viewport).toEqual({ w: 1280, h: 720 });
    expect(stepsOf(s)).toEqual([{ step: 'type', name: 'New item', role: 'textbox', text: 'Buy milk' }, { step: 'click', name: 'Add', role: 'button' }, { step: 'click', name: 'Settings', role: 'link' }, { step: 'select', name: 'Theme', role: 'combobox', value: 'Dark' }, { step: 'click', name: 'Save', role: 'button' }]);
    const [loaded, typed, added, settings, chosen, saved] = s.moments;
    expect(loaded).toEqual({ step: null, print: null, route: '/list', lines: ['List', 'New item Add'], console: [], network: [], shot: null, settled: true });
    // Typing is one step, the field's last value, with the field's print.
    expect(typed?.print).toEqual({ text: 'New item', path: '#panel-home>label>input' });
    expect(typed?.lines).toEqual(['List', 'New item Add']);
    expect(added).toEqual(expect.objectContaining({ print: { text: 'Add', path: '#panel-home>button' }, route: '/list', lines: ['List', 'New item Add', 'Buy milk'], shot: 'shot-1' }));
    expect(settings).toEqual(expect.objectContaining({ route: '/list/settings', lines: ['List', 'Settings', 'Theme Light Dark Save'] }));
    expect(chosen?.route).toBe('/list/settings');
    expect(saved).toEqual({ step: { step: 'click', name: 'Save', role: 'button' }, print: { text: 'Save', path: '#panel-settings>button' }, route: '/list/settings', lines: ['List', 'Settings', 'Theme Light Dark Save', 'Saved: Dark'], console: ['warn: saved twice'], network: ['GET /api/save → 200'], shot: null, settled: true });
    // The typing moved nothing on the page: settled without a word from the page.
    expect(typed?.settled).toBe(true);
    // The page as it loaded, then the snapshot: settled by the idle after it.
    expect(s.moments.map((m) => m.settled)).toEqual([true, true, true, true, true, true]);
    expect(s.hash).toMatch(/^[0-9a-f]{16}$/u);
  });

  it('hashes what a session tests, not when: the same browsing twice is one hash, one more click is another', () => {
    const late = browsed().map((e) => ({ ...e, timestamp: e.timestamp + 100_000 }));
    expect(readSession(late).hash).toBe(readSession(browsed()).hash);
    expect(readSession([...browsed(), click(ID.home, 9000)]).hash).not.toBe(readSession(browsed()).hash);
  });

  it('names a click on a word inside a button after the button, and a click on nothing interactive after nothing', () => {
    const s = readSession([meta('http://x.test/'), snapshot(), click(ID.addText), click(ID.h1Text)]);
    expect(stepsOf(s)).toEqual([{ step: 'click', name: 'Add', role: 'button' }, { step: 'click', name: '', role: '' }]);
    expect(s.moments[2]?.print).toBeNull();
  });

  it('reads a checkbox click as one act, a press on a field and the typing after it as the typing, and a masked field as the stars the recorder left', () => {
    const ticked = readSession([meta('http://x.test/'), snapshot(), click(ID.field), { type: 3, data: { source: 5, id: ID.field, text: '', isChecked: true }, timestamp: 2001 }]);
    expect(stepsOf(ticked)).toEqual([{ step: 'click', name: 'New item', role: 'textbox' }]);
    const typed = readSession([meta('http://x.test/'), snapshot(), click(ID.field), input(ID.field, '*****', 2002), click(ID.add, 2003)]);
    expect(stepsOf(typed)).toEqual([{ step: 'type', name: 'New item', role: 'textbox', text: '*****' }, { step: 'click', name: 'Add', role: 'button' }]);
  });

  it('leaves a moment unsettled when the page moved after the step and never said idle before the next', () => {
    const s = readSession([meta('http://x.test/'), snapshot(), click(ID.add, 2000), mutation({ texts: [{ id: ID.h1Text, value: 'Busy' }] }, 2001), click(ID.home, 2100), factEvent({ kind: 'idle', data: { ms: 500 } }, 2700)]);
    expect(s.moments.map((m) => m.settled)).toEqual([true, false, true]);
  });

  it('compares routes as paths: one app on any origin', () => {
    expect(pathOf('http://127.0.0.1:5173/list/settings?x=1#top')).toBe('/list/settings?x=1#top');
    expect(pathOf('not a url')).toBe('not a url');
  });
});
