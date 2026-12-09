// The keys of the three surfaces a command opens (pass 4 §2). Two of them hold a list, so `↑↓` has to walk it
// rather than scroll the box — and `d` on a list is the one key in the product that changes something without a
// card, so what it acts on has to be exactly the row the bar is drawn on.
import { describe, expect, it } from 'vitest';
import { keyContext } from '../evals/kit.js';
import { KEY } from './keys.js';
import { routeKey, type Command } from './keymap.js';
import type { Ask } from './screens/opened.js';
import { CHECKS_DEMO as CHECKS, MEMORY_DEMO as MEMORY, REPORT_DEMO as REPORT } from './screens/opened-demo.js';
import { WHY_DEMO } from './screens/gate.js';
import { whyAction } from './memory-action.js';



const on = (input: string, o: { readonly screen: NonNullable<ReturnType<typeof keyContext>['ui']['screen']>; readonly ask: Ask }): ReturnType<typeof routeKey> =>
  routeKey(keyContext({ input, ui: { ...keyContext().ui, screen: o.screen, surface: o.ask } }));

const walking = (at: number): { readonly screen: { readonly kind: 'memory'; readonly memory: typeof MEMORY }; readonly ask: Ask } => ({ screen: { kind: 'memory', memory: MEMORY }, ask: { kind: 'memory', arg: '', at } });

// Walk 6: a kept line is `m17` on its `/why` screen, and `o` and `d` hand that id to the form as it is.
describe('the /why screen’s keys', () => {
  const pressed = (input: string, count: string): { readonly name: string | undefined; readonly memory: string | undefined } | null => {
    const commands = whyAction(keyContext({ input, ui: { ...keyContext().ui, screen: { kind: 'why', why: { ...WHY_DEMO, count } } } }));
    const form = commands?.find((c): c is Extract<Command, { type: 'patch' }> => c.type === 'patch')?.patch.commandForm;
    return commands === null ? null : { name: form?.spec.name, memory: form?.values['memory'] };
  };
  it('opens the override or the forget form on the row’s m17, and nothing on a count that names no row', () => {
    expect([pressed('o', 'm17'), pressed('d', 'm17'), pressed('o', WHY_DEMO.count)]).toEqual([{ name: '/override', memory: 'm17' }, { name: '/forget', memory: 'm17' }, null]);
  });
});

describe('the memory list', () => {
  it('keeps the search words that arrive together with its opening slash', () => {
    expect(on('/project', walking(0))).toContainEqual({ type: 'patch', patch: { surface: { kind: 'memory', arg: '', at: 0, searching: true, filter: 'project' } } });
  });
  it('walks with the arrows rather than scrolling the box', () => {
    const down = routeKey(keyContext({ key: { ...keyContext().key, downArrow: true }, ui: { ...keyContext().ui, screen: { kind: 'memory', memory: MEMORY }, surface: { kind: 'memory', arg: '', at: 0 } } }));
    expect(down).toContainEqual({ type: 'patch', patch: { surface: { kind: 'memory', arg: '', at: 1, scrolling: false }, modalScroll: 0 } });
    expect(down.some((c) => c.type === 'scroll-modal')).toBe(false);
  });

  it('previews the actual memory or grant before applying the different action', () => {
    const chosen = (at: number) => {
      const commands = on(KEY.forget, walking(at));
      expect(commands.some((c) => c.type === 'call' || c.type === 'line')).toBe(false);
      const patch = commands.find((c): c is Extract<Command, { type: 'patch' }> => c.type === 'patch');
      return patch?.patch.commandForm;
    };
    expect(chosen(0)?.values['id']).toBe('m3');
    expect(chosen(1)?.values['id']).toBe('m4');
    expect(chosen(0)?.spec.operations[0]?.line).toBe('/forget {id}');
    expect(chosen(2)?.values['id']).toBe('9');
    expect(chosen(2)?.spec.operations[0]?.call).toBe('grant.revoke');
  });

  it('keeps the selected row and filter for the return from confirmation', () => {
    const commands = on(KEY.forget, walking(1));
    const patch = commands.find((c): c is Extract<Command, { type: 'patch' }> => c.type === 'patch');
    expect(patch?.patch.commandReturn).toEqual({ screen: { kind: 'memory', memory: MEMORY }, surface: { kind: 'memory', arg: '', at: 1 } });
    expect(patch?.patch.screen).toBeNull();
  });

  // The owner, 2026-10-07: a `↓` past the end counted on where nobody saw it, and every `↑` after it walked nothing.
  it('stops at the last row, and walks back from one past it at once', () => {
    const arrow = (dir: 'upArrow' | 'downArrow', at: number): ReturnType<typeof routeKey> =>
      routeKey(keyContext({ key: { ...keyContext().key, [dir]: true }, ui: { ...keyContext().ui, screen: { kind: 'memory', memory: MEMORY }, surface: { kind: 'memory', arg: '', at } } }));
    expect(arrow('downArrow', 2)).toContainEqual({ type: 'patch', patch: { surface: { kind: 'memory', arg: '', at: 2, scrolling: false }, modalScroll: 0 } });
    expect(arrow('upArrow', 9)).toContainEqual({ type: 'patch', patch: { surface: { kind: 'memory', arg: '', at: 1, scrolling: false }, modalScroll: 0 } });
  });

  it('opens /why on the memory under the bar, and on nothing else', () => {
    expect(on(KEY.why, walking(0))).toContainEqual({ type: 'line', text: '/why m3' });
    // A grant has no `why` to open: it is not a rule, it is a decision you made on a card.
    expect(on(KEY.why, walking(2)).some((c) => c.type === 'line')).toBe(false);
  });

  it('acts on nothing at all when the list is empty', () => {
    const empty = { screen: { kind: 'memory' as const, memory: { ...MEMORY, kept: [], grants: [] } }, ask: { kind: 'memory' as const, arg: '', at: 0 } };
    expect(on(KEY.forget, empty).some((c) => c.type === 'call')).toBe(false);
  });
});

describe('the report surface', () => {
  const report = { screen: { kind: 'report' as const, report: REPORT }, ask: { kind: 'report' as const, arg: '7', at: 0 } };

  it('opens the diff of the task it is about, and closes as it goes', () => {
    const said = on(KEY.diff, report);
    expect(said).toContainEqual({ type: 'line', text: '/diff 7' });
    expect(said).toContainEqual({ type: 'patch', patch: { screen: null, surface: null } });
  });

  it('merges it with the key the status line already promises for a finished task, and only where its footer offers it', () => {
    const waiting = { ...report, screen: { ...report.screen, report: { ...REPORT, keys: [...REPORT.keys, { key: KEY.merge, label: 'merge it' }] } } };
    expect(on(KEY.merge, waiting)).toContainEqual({ type: 'line', text: '/merge 7' });
    // The fifth walk, 2026-11-29: a merged task's report offered `m merge it`; its footer offers no merge now, nor does `m`.
    expect(on(KEY.merge, report).filter((c) => c.type === 'line')).toEqual([]);
  });
});

describe('the checks surface', () => {
  const checks = { screen: { kind: 'checks' as const, checks: CHECKS }, ask: { kind: 'checks' as const, arg: '', at: 0 } };

  it('opens the declaration preview before writing anything', () => {
    const said = on(KEY.write, checks);
    expect(said).toContainEqual({ type: 'line', text: '/checks write' });
    expect(said.some((c) => c.type === 'call')).toBe(false);
    expect(said.some((c) => c.type === 'patch' && c.patch.screen === null)).toBe(false);
  });
});

describe('what closes one', () => {
  it('Esc drops the view and the ask together, so nothing re-fetches behind it', () => {
    const esc = routeKey(keyContext({ key: { ...keyContext().key, escape: true }, ui: { ...keyContext().ui, screen: { kind: 'checks', checks: CHECKS }, surface: { kind: 'checks', arg: '', at: 0 } } }));
    expect(esc).toContainEqual({ type: 'patch', patch: { screen: null, surface: null } });
  });
});
