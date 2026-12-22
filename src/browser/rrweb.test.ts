import { describe, expect, it } from 'vitest';
import { el, ID, incremental, snapshot, text } from './recording-fixture.js';
import { TAG } from './protocol.js';
import { createDoc } from './rrweb.js';

/** A document with the first screen applied. */
const loaded = (): ReturnType<typeof createDoc> => {
  const doc = createDoc();
  doc.apply(snapshot());
  return doc;
};

describe('a recording read as a document (T7)', () => {
  it('applies the snapshot and reads the words as get_text would: blocks as lines, the chrome and the hidden left out', () => {
    const doc = createDoc();
    expect(doc.apply({ type: 4, data: { href: 'http://127.0.0.1:5173/list', width: 1280, height: 720 }, timestamp: 999 })).toEqual({ kind: 'meta', href: 'http://127.0.0.1:5173/list', width: 1280, height: 720 });
    expect(doc.apply(snapshot())).toEqual({ kind: 'snapshot' });
    expect(doc.href()).toBe('http://127.0.0.1:5173/list');
    expect(doc.lines()).toEqual(['List', 'New item Add']);
  });

  it('keeps a header, footer or aside of the content’s own, and leaves the page’s out', () => {
    let id = 0;
    const node = (tag: string, ...children: unknown[]): unknown => el((id += 1), tag, {}, children);
    const said = (tag: string, words: string): unknown => node(tag, text((id += 1), words));
    const linesOf = (...body: unknown[]): readonly string[] => {
      const doc = createDoc();
      doc.apply({ type: 2, timestamp: 0, data: { node: { type: 0, id: 0, childNodes: [node('html', node('body', ...body))] } } });
      return doc.lines();
    };
    const page = [said('header', 'Site'), said('aside', 'Sidebar')];
    const content = (tag: string): unknown => node(tag, said('header', 'By Ada'), said('nav', 'Contents'), said('p', 'The text'), said('aside', 'A note'), said('footer', 'Sources'));
    for (const tag of ['article', 'main', 'section']) expect(linesOf(...page, content(tag), said('footer', 'Terms')), tag).toEqual(['By Ada', 'The text', 'A note', 'Sources']);
  });

  it('names an element as the mirror would — its role, its label, its place — by the id the recorder gave it', () => {
    const doc = loaded();
    expect(doc.element(ID.add)).toEqual({ tag: 'button', role: 'button', name: 'Add', path: '#panel-home>button' });
    expect(doc.element(ID.field)).toEqual({ tag: 'input', role: 'textbox', name: 'New item', path: '#panel-home>label>input' });
    expect(doc.element(ID.settings)).toEqual({ tag: 'a', role: 'link', name: 'Settings', path: 'main>nav>a:nth-of-type(2)' });
    expect(doc.element(ID.theme)).toEqual({ tag: 'select', role: 'combobox', name: 'Theme', path: '#panel-settings>label>select' });
    expect(doc.element(ID.h1Text)).toBeNull();
    expect(doc.element(ID.savedText + 1)).toBeNull();
    // A press on the word inside the button is a press on the button; on the heading, on nothing.
    expect(doc.pressed(ID.addText)).toEqual(doc.element(ID.add));
    expect(doc.pressed(ID.add)).toEqual(doc.element(ID.add));
    expect(doc.pressed(ID.h1Text)).toBeNull();
    // A click on a label is a click on its field — the one it wraps here.
    expect(doc.pressed(ID.labelText)).toEqual(doc.element(ID.field));
  });

  it('applies mutations in rrweb\'s order — removes, adds in whatever order they come, texts, attributes — and the lines follow', () => {
    const doc = loaded();
    // The item added: its text node listed before its element, as a mutation may list them.
    expect(doc.apply(incremental({ source: 0, texts: [], attributes: [], removes: [], adds: [{ parentId: ID.item, nextId: null, node: text(ID.itemText, 'Buy milk') }, { parentId: ID.list, nextId: null, node: el(ID.item, 'li', {}) }] }))).toEqual({ kind: 'mutation' });
    expect(doc.lines()).toEqual(['List', 'New item Add', 'Buy milk']);
    // The panels swapped: `hidden` taken off one and put on the other, as attribute changes.
    doc.apply(incremental({ source: 0, texts: [], attributes: [{ id: ID.panelHome, attributes: { hidden: '' } }, { id: ID.panelSettings, attributes: { hidden: null } }], removes: [], adds: [] }));
    expect(doc.lines()).toEqual(['List', 'Settings', 'Theme Light Dark Save']);
    doc.apply(incremental({ source: 0, texts: [{ id: ID.savedText, value: 'Saved: Dark' }], attributes: [], removes: [], adds: [{ parentId: ID.saved, nextId: null, node: text(ID.savedText, '') }] }));
    expect(doc.lines()).toEqual(['List', 'Settings', 'Theme Light Dark Save', 'Saved: Dark']);
    // Removed: gone from the lines, and its id is nobody's.
    doc.apply(incremental({ source: 0, texts: [], attributes: [], removes: [{ parentId: ID.panelSettings, id: ID.save }], adds: [] }));
    expect(doc.lines()).toEqual(['List', 'Settings', 'Theme Light Dark', 'Saved: Dark']);
    expect(doc.element(ID.save)).toBeNull();
  });

  it('reads a click, an input, a fact and a shot, and nothing else', () => {
    const doc = loaded();
    expect(doc.apply(incremental({ source: 2, type: 2, id: ID.add, x: 1, y: 2 }))).toEqual({ kind: 'click', id: ID.add });
    expect(doc.apply(incremental({ source: 2, type: 1, id: ID.add, x: 1, y: 2 }))).toEqual({ kind: 'other' });
    expect(doc.apply(incremental({ source: 5, id: ID.field, text: 'Buy', isChecked: false }))).toEqual({ kind: 'input', id: ID.field, text: 'Buy', checked: false });
    expect(doc.apply(incremental({ source: 3, id: 1, x: 0, y: 100 }))).toEqual({ kind: 'other' });
    expect(doc.apply({ type: 5, data: { tag: TAG.fact, payload: { kind: 'route', data: { url: 'http://127.0.0.1:5173/list/settings' } } }, timestamp: 3000 })).toEqual({ kind: 'fact', fact: { kind: 'route', data: { url: 'http://127.0.0.1:5173/list/settings' } } });
    expect(doc.href()).toBe('http://127.0.0.1:5173/list/settings');
    expect(doc.apply({ type: 5, data: { tag: TAG.shot, payload: 'abc' }, timestamp: 3001 })).toEqual({ kind: 'shot', data: 'abc' });
    expect(doc.apply({ type: 5, data: { tag: 'nobody', payload: 1 }, timestamp: 3002 })).toEqual({ kind: 'other' });
    expect(doc.apply({ type: 1, data: {}, timestamp: 3003 })).toEqual({ kind: 'other' });
  });
});
