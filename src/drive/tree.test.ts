import { describe, expect, it } from 'vitest';
import { createTrees, diffTrees, linesOf, type Snapshot } from './tree.js';

const box = { x: 0, y: 0, w: 10, h: 10 };
const snap = (lines: readonly string[], refs: readonly string[]): Snapshot => ({ of: 'snapshot', text: lines.join('\n'), refs: refs.map((ref) => ({ ref, role: 'button', name: ref, box })), more: 0 });

describe('diffTrees', () => {
  it('is the change and nothing else: + new, - gone, ~ a ref whose line moved; the same line is silent', () => {
    const before = ['nav "Site"', 'link "Home" [e1]', 'button "Save" [e2]', 'textbox "Name" [e3] = "Ada"'];
    const after = ['nav "Site"', 'link "Home" [e1]', 'textbox "Name" [e3] = "Ada Lovelace"', 'link "Report 1" [e4]'];
    expect(diffTrees(before, after)).toEqual(['~ textbox "Name" [e3] = "Ada Lovelace"', '+ link "Report 1" [e4]', '- button "Save" [e2]']);
    expect(diffTrees(after, after)).toEqual([]);
  });
  it('counts plain lines as a multiset: two headings gone, one back', () => {
    expect(diffTrees(['h2 "A"', 'h2 "A"', 'h2 "A"'], ['h2 "A"', 'h2 "B"'])).toEqual(['+ h2 "B"', '- h2 "A"', '- h2 "A"']);
  });
  it('linesOf drops the empty line a snapshot with no rows would be', () => {
    expect(linesOf('')).toEqual([]);
    expect(linesOf('a\nb')).toEqual(['a', 'b']);
  });
});

describe('fingerprint', () => {
  it('is the same page whatever it was numbered, and another page when a word moved', () => {
    const t = createTrees();
    const a = t.took(1, snap(['link "Home" [e1]', 'button "Save" [e2]'], ['e1', 'e2'])).kept.fingerprint;
    const renumbered = t.took(2, snap(['link "Home" [e7]', 'button "Save" [e9]'], ['e7', 'e9'])).kept.fingerprint;
    const moved = t.took(3, snap(['link "Home" [e1]', 'button "Saved" [e2]'], ['e1', 'e2'])).kept.fingerprint;
    expect(a).toBe(renumbered);
    expect(a).not.toBe(moved);
    expect(a).toMatch(/^[0-9a-f]{16}$/u);
  });
  it('is the same state while only plain words move, which the diff still says', () => {
    const t = createTrees();
    const price = (words: string): Snapshot => { const s = snap([`text "${words}" [e1]`, 'button "Save" [e2]'], ['e1', 'e2']); return { ...s, refs: s.refs.map((r) => (r.ref === 'e1' ? { ...r, plain: true } : r)) }; };
    const before = t.took(1, price('418')).kept, after = t.took(1, price('419'));
    expect(after.kept.fingerprint).toBe(before.fingerprint);
    expect(after.diff).toEqual(['~ text "419" [e1]']);
  });
});

describe('what the page looks like', () => {
  // Proof run 13: a theme toggle and a sidebar collapse change no element's line, and read as "stuck".
  it('leads the lines, and a change to it is a changed screen', () => {
    const t = createTrees();
    const light = t.took(1, { ...snap(['button "Theme" [e1]'], ['e1']), page: 'page: light · aside 224px' }).kept;
    const dark = t.took(1, { ...snap(['button "Theme" [e1]'], ['e1']), page: 'page: dark · aside 224px' }).kept;
    expect(light.lines[0]).toBe('page: light · aside 224px');
    expect(dark.fingerprint).not.toBe(light.fingerprint);
    // A page that says nothing of its look reads as it always did.
    expect(t.took(2, snap(['button "Theme" [e1]'], ['e1'])).kept.lines).toEqual(['button "Theme" [e1]']);
  });
});

describe('createTrees', () => {
  it('keeps a snapshot per tab and diffs it against the one before; the first diff is every line', () => {
    const t = createTrees();
    const first = t.took(1, snap(['button "Save" [e1]'], ['e1']));
    expect(first.diff).toEqual(['+ button "Save" [e1]']);
    const second = t.took(1, snap(['button "Save" [e1]', 'link "Next" [e2]'], ['e1', 'e2']));
    expect(second.diff).toEqual(['+ link "Next" [e2]']);
    expect(t.last(1)?.lines).toEqual(['button "Save" [e1]', 'link "Next" [e2]']);
    expect(t.last(2)).toBeNull();
    // Another tab is another tree.
    expect(t.took(2, snap(['button "Save" [e1]'], ['e1'])).diff).toEqual(['+ button "Save" [e1]']);
  });
  it('resolves a ref only until the next route: stale after, unknown when no snapshot lists it', () => {
    const t = createTrees();
    expect(t.resolve(1, 'e1')).toEqual({ ok: false, error: { code: 'unknown', ref: 'e1' } });
    t.took(1, snap(['button "Save" [e1]'], ['e1']));
    expect(t.resolve(1, 'e1')).toMatchObject({ ok: true, value: { ref: 'e1', role: 'button' } });
    expect(t.resolve(1, 'e9')).toEqual({ ok: false, error: { code: 'unknown', ref: 'e9' } });
    t.routed(1);
    expect(t.resolve(1, 'e1')).toEqual({ ok: false, error: { code: 'stale', ref: 'e1' } });
    // A snapshot taken after the route is good again — and keeps the same ref for the same element.
    t.took(1, snap(['button "Save" [e1]'], ['e1']));
    expect(t.resolve(1, 'e1').ok).toBe(true);
    // A route on another tab changes nothing here.
    t.routed(2);
    expect(t.resolve(1, 'e1').ok).toBe(true);
  });
});

describe('a frame\'s route (T38)', () => {
  const framed = snap(['iframe "Pay" [e1]', '  button "Pay" [f3.e1]'], ['e1', 'f3.e1']);
  const stale = (ref: string): unknown => ({ ok: false, error: { code: 'stale', ref } });
  it('stales the frame\'s refs alone; the page\'s route stales the top\'s and not a frame\'s', () => {
    const t = createTrees();
    t.took(1, framed);
    t.routed(1, 3);
    expect([t.resolve(1, 'f3.e1'), t.resolve(1, 'e1').ok]).toEqual([stale('f3.e1'), true]);
    t.took(1, framed);
    t.routed(1);
    expect([t.resolve(1, 'e1'), t.resolve(1, 'f3.e1').ok]).toEqual([stale('e1'), true]);
  });
});
