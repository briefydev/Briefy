import { describe, expect, it } from 'vitest';
import { app, box, HOME as home } from './fixture.js';
import { canAct, centre, createRefs, findNamed, treeless, wordsOf, type Node } from './tree.js';

describe('createRefs', () => {
  it('lists what can be acted on with a ref and the rest by its words, keeps a ref across reads, numbers a new element afresh, and renumbers after a screen fact', () => {
    const refs = createRefs();
    const first = refs.snapshot(home());
    expect(first.text.split('\n')).toEqual(['heading "Home"', 'text "No rows yet"', 'button "Alert" [e1]', 'element "Home" [e2]', 'element "Add" [e3]']);
    expect(first.refs.map((r) => r.ref)).toEqual(['e1', 'e2', 'e3']);
    // The same screen, one field typed into and one element more: the old refs stay, the field's value is said.
    const typed: Node[] = [...home(), { role: 'textbox', name: 'Name', box: box(200), value: 'Ada' }];
    const second = refs.snapshot(typed);
    expect(second.text).toContain('button "Alert" [e1]');
    expect(second.text).toContain('textbox "Name" [e4] = "Ada"');
    expect(refs.boxOf('e4')?.value).toBe('Ada');
    // A moved element keeps its ref: the box is where the screen put it, not who it is.
    const moved = refs.snapshot(home().map((n) => (n.name === 'Alert' ? { ...n, box: box(600) } : n)));
    expect(moved.refs.find((r) => r.ref === 'e1')?.box.y).toBe(600);
    // After a screen fact every old number is gone and the next read counts on: e1 never means another element.
    refs.moved();
    const after = refs.snapshot(home());
    expect(after.refs.map((r) => r.ref)).toEqual(['e5', 'e6', 'e7']);
    expect(refs.boxOf('e1')).toBeNull();
    expect(refs.last().map((r) => r.name)).toEqual(['Alert', 'Home', 'Add']);
  });

  it('tells two elements called the same apart by their ordinal, and a nameless element from a named one', () => {
    const refs = createRefs();
    const twins = refs.snapshot([app(), { role: 'button', name: 'Save', box: box(1) }, { role: 'button', name: 'Save', box: box(2) }, { role: 'element', name: '', box: box(3) }]);
    expect(twins.refs.map((r) => `${r.ref}@${String(r.box.y)}`)).toEqual(['e1@1', 'e2@2']);
    expect(canAct({ role: 'element', name: '', box: box(3) })).toBe(false);
    expect(canAct({ role: 'checkbox', name: '', box: box(3) })).toBe(true);
  });
});

describe('treeless · wordsOf · findNamed · centre', () => {
  it('reads a canvas as tree-less, the words top to bottom, an element by its words or the words within, of a role', () => {
    expect(treeless([app(), { role: 'other', name: '', box: box(1) }])).toBe(true);
    expect(treeless(home())).toBe(false);
    expect(wordsOf([...home(), { role: 'textbox', name: 'Name', box: box(200), value: 'Ada' }])).toBe('Home\nNo rows yet\nAlert\nHome\nAdd\nName: Ada');
    const refs = createRefs();
    refs.snapshot(home());
    expect(findNamed(refs.last(), 'add', undefined)?.ref).toBe('e3');
    expect(findNamed(refs.last(), 'Home', 'element')?.ref).toBe('e2');
    expect(findNamed(refs.last(), 'Home', 'button')).toBeNull();
    expect(findNamed(refs.last(), 'aler', undefined)?.ref).toBe('e1');
    expect(centre({ x: 24, y: 156, w: 354, h: 48 })).toEqual({ x: 201, y: 180 });
  });

  it('tells two controls of one name apart by the words beside them and around them', () => {
    const at = (name: string, y: number, role = 'text') => ({ role, name, box: { x: 0, y, w: 100, h: 20 } });
    const guards = (nodes: Parameters<ReturnType<typeof createRefs>['snapshot']>[0]) => createRefs().snapshot(nodes).refs.map((r) => r.guard);
    const [ann, bob] = guards([at('Ann', 0), at('Archive', 5, 'button'), at('Bob', 100), at('Archive', 105, 'button')]);
    expect(ann).not.toBe(bob);
    // The only one left still says whose it is, with its words beside it or above it.
    expect(guards([at('Eve', 0), at('Archive', 5, 'button')])).not.toEqual(guards([at('Bob', 0), at('Archive', 5, 'button')]));
    expect(guards([at('Eve', 0), at('Archive', 40, 'button')])).not.toEqual(guards([at('Bob', 0), at('Archive', 40, 'button')]));
    expect(guards([at('Bob', 0), at('Archive', 5, 'button')])).toEqual(guards([at('Bob', 300), at('Archive', 305, 'button')]));
  });
});
