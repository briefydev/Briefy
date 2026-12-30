import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { outcomes } from '../drive/fixture.js';
import type { Acted, ActStep, ActingHands } from '../drive/hands.js';
import { ADD, app, box, HOME, opened, scripted } from './fixture.js';

/** A batch on the screen as it is, its refs by the names the screen shows. */
const acted = async (h: ActingHands, steps: (ref: (name: string) => string) => readonly ActStep[]): Promise<Acted> => {
  const basis = await h.look();
  if (!basis.ok) throw new Error(basis.error);
  const did = await h.act(steps((name) => basis.value.kept.refs.find((r) => r.name === name)?.ref ?? ''), basis.value);
  if (!did.ok) throw new Error(did.error);
  return did.value;
};

describe('a batch of acts on a phone', () => {
  it('answers a tap that opens another view and a field typed into, with what the field holds', async () => {
    const h = await opened(scripted((st, p) => { if (p.y > 800) st.screen = ADD('old'); }));
    const went = await acted(h, (ref) => [{ step: 'tap', ref: ref('Add'), expect: 'Save' }]);
    expect([outcomes(went), went.receipts[0]?.events]).toEqual([['expected'], [{ kind: 'route', url: 'dev.fixture · Add' }]]);
    const typed = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: 'Ada' }]);
    expect(typed.receipts.map((r) => [r.outcome, r.note])).toEqual([['changed', 'its value is "Ada" now']]);
    expect(typed.look.fields).toMatchObject([{ role: 'textbox', name: 'Name', value: 'Ada' }]);
    const long = 'a'.repeat(75), more = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: long }]);
    expect(more.receipts[0]?.note).toBe(`its value is "${'a'.repeat(60)}" now (the first 60 of 75 characters)`);
  });

  it('says a field holds other than what was typed, and never a kept secret or a value the field does not show', async () => {
    const s = scripted();
    s.screen = ADD();
    // As a site that turns an upper bound into a range does, and a password field that shows no value.
    let shown = true;
    const { text: typing, tree } = s.platform, h = await opened({ ...s, platform: { ...s.platform,
      text: async (t) => {
        const got = await typing(t);
        s.screen = s.screen.map((n) => (n.name === 'Name' && n.value?.endsWith('100') === true && !n.value.startsWith('80') ? { ...n, value: `80 to ${n.value}` } : n));
        return got;
      },
      tree: async () => {
        const got = await tree();
        return shown || !got.ok ? got : ok(got.value.map((n) => { const bare = { ...n }; delete bare.value; return bare; }));
      },
    } });
    const rewritten = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: '100' }]);
    expect(rewritten.receipts.map((r) => r.note)).toEqual(['its value is "80 to 100" now, not "100" as typed']);
    const held = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: '42' }]);
    expect(held.receipts.map((r) => r.note)).toEqual(['its value is "42" now']);
    const long = `${'b'.repeat(75)}100`, cut = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: long }]);
    expect(cut.receipts[0]?.note).toBe(`its value is "80 to ${'b'.repeat(54)}" now (the first 60 of 84 characters), not "${'b'.repeat(60)}" (the first 60 of 78 characters) as typed`);
    const sealed = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: '', secret: 'password' }]);
    expect(sealed.receipts[0]?.note ?? '').not.toContain('as typed');
    shown = false;
    const unshown = await acted(h, (ref) => [{ step: 'type', ref: ref('Name'), text: '7' }]);
    expect(unshown.receipts[0]?.note ?? '').not.toMatch(/7|as typed/u);
    shown = true;
    const tapped = await acted(h, (ref) => [{ step: 'tap', ref: ref('Save') }]);
    expect(tapped.receipts[0]?.note ?? '').not.toContain('as typed');
  });

  it('stops at a tap that changed nothing, and taps once', async () => {
    const s = scripted(), h = await opened(s);
    expect(outcomes(await acted(h, (ref) => [{ step: 'tap', ref: ref('Alert') }, { step: 'tap', ref: ref('Add') }]))).toEqual(['nothing changed']);
    expect(s.acts.filter((a) => a.startsWith('tap'))).toHaveLength(1);
  });

  it('ends at an alert, and tells a step that sent nothing from one that broke off', async () => {
    const s = scripted((st) => { st.screen = [app(), { role: 'text', name: 'Delete it?', box: box(300) }, { role: 'button', name: 'OK', box: box(360) }]; });
    const h = await opened(s);
    const alerted = await acted(h, (ref) => [{ step: 'tap', ref: ref('Alert') }, { step: 'tap', ref: ref('Add') }]);
    expect(alerted.receipts.map((r) => r.events.map((e) => e.kind).at(-1))).toEqual(['dialog']);
    s.screen = HOME();
    expect(outcomes(await acted(h, () => [{ step: 'tap', name: 'Nowhere' }]))).toEqual(['failed']);
    expect(outcomes(await acted(h, () => [{ step: 'click', name: 'Alert' }]))).toEqual(['failed']);
    const deaf = scripted();
    deaf.screen = ADD();
    const late = await opened({ ...deaf, platform: { ...deaf.platform, text: () => Promise.resolve({ ok: false, error: 'the keyboard went' }) } });
    expect((await acted(late, (ref) => [{ step: 'type', ref: ref('Name'), text: 'Ada' }])).receipts).toMatchObject([{ outcome: 'unknown', why: 'the keyboard went' }]);
  });

  it('keeps the receipts of an app that crashed, with the crash as the reason', async () => {
    const s = scripted((st) => { st.screen = [app('SpringBoard')]; st.running = false; st.crash = 'the app crashed: EXC_CRASH'; });
    const did = await acted(await opened(s), (ref) => [{ step: 'tap', ref: ref('Alert') }, { step: 'tap', ref: ref('Add') }]);
    expect([outcomes(did), did.lost]).toEqual([['unknown'], 'the app crashed: EXC_CRASH']);
  });

  it('lists only the rows that hold the words sought', async () => {
    const found = await (await opened(scripted())).look({ find: 'alert' });
    expect(found.ok ? found.value.kept.refs.map((r) => r.name) : found.error).toEqual(['Alert']);
  });
});
