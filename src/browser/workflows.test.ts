import { describe, expect, it } from 'vitest';
import type { PlanStep } from '../drive/plan.js';
import { bootHarness } from '../harness/fixture.js';
import { workflowGoal, workflowSubject } from '../memory/kinds.js';
import { FROM_GOAL, induced, workflowsOn, workflowText } from './workflows.js';

const GOAL = 'log in as ada@example.com with the password hunter2';
const KEY = { hands: 'browser', origin: 'http://127.0.0.1:5003', goal: GOAL };
const login = (o: { readonly user: string; readonly pass: string; readonly press: string; readonly role?: string; readonly text?: string }): readonly PlanStep[] => [
  { step: 'type', role: 'textbox', name: o.user, text: 'ada@example.com' },
  { step: 'type', role: 'textbox', name: o.pass, text: o.text ?? 'hunter2' },
  { step: 'click', role: o.role ?? 'button', name: o.press },
  { step: 'wait', signal: 'route' },
  { step: 'expect', fact: 'text', value: 'Welcome, ada' },
];
const A = { origin: 'http://127.0.0.1:5001', steps: login({ user: 'Email', pass: 'Password', press: 'Sign in' }) };
const B = { origin: 'http://127.0.0.1:5002', steps: login({ user: 'Username', pass: 'Password', press: 'Log in' }) };

describe('a workflow induced from two sites (T9, D14)', () => {
  it('is the acts the flows share, in order, with what each site called an element as a find slot and a role only where shared', () => {
    const w = induced(KEY, [A, B]);
    expect(w).toEqual({
      goal: GOAL,
      hands: 'browser',
      sites: ['http://127.0.0.1:5001', 'http://127.0.0.1:5002'],
      slots: [
        { step: 'type', role: 'textbox', find: 'Email | Username', text: 'ada@example.com' },
        { step: 'type', role: 'textbox', find: 'Password', text: 'hunter2' },
        { step: 'click', role: 'button', find: 'Sign in | Log in' },
        { step: 'wait', signal: 'route' },
        { step: 'expect', fact: 'text', value: 'Welcome, ada' },
      ],
    });
    // One site, or nothing shared that acts: no workflow.
    expect(induced(KEY, [A])).toBeNull();
    expect(induced(KEY, [A, { origin: B.origin, steps: [{ step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Welcome, ada' }] }])).toBeNull();
  });

  it('carries a typed text only where the goal spells it, drops an act one site alone needed, keeps a differing value one each, and a navigate as its path', () => {
    const secret = { hands: 'browser', origin: 'x', goal: 'log in' };
    const w = induced(secret, [A, B]);
    expect(w?.slots[0]).toEqual({ step: 'type', role: 'textbox', find: 'Email | Username', text: FROM_GOAL });
    expect(w?.slots[1]).toEqual({ step: 'type', role: 'textbox', find: 'Password', text: FROM_GOAL });
    // Site B opens the form first, lands elsewhere, and its button is a link: the opener is B's alone, the check keeps both routes, the role goes.
    const opener: PlanStep[] = [{ step: 'navigate', url: 'http://127.0.0.1:5002/account/login' }, { step: 'click', role: 'button', name: 'Open form' }, { step: 'wait', signal: 'idle' }];
    const c = induced(KEY, [{ ...A, steps: [{ step: 'navigate', url: 'http://127.0.0.1:5001/login' }, ...A.steps, { step: 'expect', fact: 'route', value: '/home' }] }, { ...B, steps: [...opener, ...login({ user: 'Username', pass: 'Password', press: 'Log in', role: 'link' }), { step: 'expect', fact: 'route', value: '/dashboard' }] }]);
    expect(c?.slots.map((s) => s['step'])).toEqual(['navigate', 'type', 'type', 'click', 'wait', 'expect', 'expect']);
    expect(c?.slots[0]).toEqual({ step: 'navigate', path: '/login | /account/login' });
    expect(c?.slots[3]).toEqual({ step: 'click', find: 'Sign in | Log in' });
    expect(c?.slots[6]).toEqual({ step: 'expect', fact: 'route', value: '/home | /dashboard' });
  });

  it('folds a third site into the slots, and says its head the way the kinds read it back', () => {
    const C = { origin: 'http://127.0.0.1:5003', steps: login({ user: 'Email address', pass: 'Password', press: 'Sign in' }) };
    const w = induced(KEY, [A, B, C]);
    if (w === null) throw new Error('no workflow');
    expect(w.slots[0]).toEqual({ step: 'type', role: 'textbox', find: 'Email | Username | Email address', text: 'ada@example.com' });
    expect(w.slots[2]).toEqual({ step: 'click', role: 'button', find: 'Sign in | Log in' });
    const text = workflowText(w);
    expect(text.startsWith(`workflow “${GOAL}” — browser, learned on 3 sites (127.0.0.1:5001, 127.0.0.1:5002, 127.0.0.1:5003): [{"step":"type"`)).toBe(true);
    expect(workflowGoal(text)).toBe(GOAL);
    expect(workflowSubject(text)).toBe(GOAL);
    expect(workflowSubject(`workflow “Log In As Ada@example.com With The Password Hunter2.” — browser, learned on 2 sites (a, b): []`)).toBe(GOAL);
    expect(workflowSubject('the site module for x is y')).toBeNull();
    // Five sites: four named, then an ellipsis; an app is an app.
    const many = workflowText({ ...w, hands: 'device', sites: ['com.a', 'com.b', 'com.c', 'com.d', 'com.e'] });
    expect(many).toContain('— device, learned on 5 apps (com.a, com.b, com.c, com.d, …):');
  });

  it('on the store: learned by the curator as a workflow memory, renewed as sites are added, offered by hands and goal alone', () => {
    const h = bootHarness();
    const seen: string[] = [];
    h.bus.subscribe((e) => { if (e.type === 'memory.written') seen.push(`${e.kind}: ${workflowGoal(e.text) ?? ''}`); });
    const w = workflowsOn({ store: h.store, curator: h.curator });
    expect(w.learn(KEY, [A])).toBeNull();
    expect(w.offered('browser', GOAL)).toEqual([]);
    expect(w.learn(KEY, [A, B])).toBe(`a workflow for “${GOAL}” is learned — 5 steps, 3 find slots, from 2 sites`);
    expect(seen).toEqual([`workflow: ${GOAL}`]);
    const rows = h.store.byKind('workflow');
    expect(rows.ok && rows.value.map((m) => [m.provenance, m.source, m.tags, m.repo])).toEqual([['curator', 'workflows', ['browser', 'workflow'], null]]);
    // The same again: reconfirmed, nothing to say. A third site: renewed, one row still.
    expect(w.learn(KEY, [A, B])).toBeNull();
    expect(w.learn(KEY, [A, B, { origin: KEY.origin, steps: login({ user: 'Email address', pass: 'Password', press: 'Sign in' }) }])).toBe(`the workflow for “${GOAL}” is renewed — 3 sites now`);
    const again = h.store.byKind('workflow');
    expect(again.ok && again.value.map((m) => m.text.includes('Email | Username | Email address'))).toEqual([true]);
    // Offered to the goal's own words, whichever case; not to another goal, not to the other hands.
    expect(w.offered('browser', 'Log in as ada@example.com with the password hunter2.')).toEqual(again.ok ? [again.value[0]?.text] : []);
    expect(w.offered('browser', 'log in')).toEqual([]);
    expect(w.offered('device', GOAL)).toEqual([]);
    // A goal with the head's own closing quote in it is read the way it was written.
    const quoted = { hands: 'browser', origin: 'x', goal: 'open “Billing” then “Invoices”' };
    expect(w.learn(quoted, [{ origin: 'a', steps: [{ step: 'click', role: 'link', name: 'Billing' }] }, { origin: 'b', steps: [{ step: 'click', role: 'link', name: 'Billing & plans' }] }])).toContain('is learned');
    expect(w.offered('browser', quoted.goal).map((t) => workflowGoal(t))).toEqual(['open "Billing" then "Invoices"']);
  });
});
