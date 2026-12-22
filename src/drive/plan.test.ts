import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { saying } from './fixture.js';
import { BROWSER_WORDS } from '../browser/words.js';
import { DEVICE_WORDS } from '../device/words.js';
import { captionOf, DECLARE_RULE, planSteps, stepSaid, type PlanInput } from './plan.js';
import { declaredOf } from './steps.js';

const input = (over: Partial<PlanInput> = {}): PlanInput => ({ goal: 'add a todo', kind: 'do', memory: [], workflows: [], where: 'https://app.example/', tree: 'textbox "New" [e1]\nbutton "Add" [e2]', text: 'Todos', ...over });

describe('planSteps', () => {
  it('asks once, rules first and the page last, and reads the steps out of whatever the model wrapped them in', async () => {
    const prompts: string[] = [];
    const plan = await planSteps(saying('Sure:\n```json\n{"steps":[{"step":"type","ref":"e1","text":"milk"},{"step":"click","ref":"e2"},{"step":"wait","signal":"idle"}],"note":""}\n```', prompts), BROWSER_WORDS, input({ memory: ['the Add button is slow'] }));
    expect(plan).toEqual({ ok: true, value: { steps: [{ step: 'type', ref: 'e1', text: 'milk' }, { step: 'click', ref: 'e2' }, { step: 'wait', signal: 'idle' }], note: '', learned: '' } });
    expect(prompts).toHaveLength(1);
    const p = prompts[0] ?? '';
    expect(p.indexOf('You drive a web page')).toBeLessThan(p.indexOf('Goal: add a todo'));
    expect(p.indexOf('Goal: add a todo')).toBeLessThan(p.indexOf('- the Add button is slow'));
    expect(p.indexOf('Known about this site')).toBeLessThan(p.indexOf('Tree:\ntextbox "New" [e1]'));
    expect(p.endsWith('Words:\nTodos')).toBe(true);
    expect(p).not.toContain('claim to check');
    expect(p).not.toContain('Done elsewhere');
  });

  it('keeps each picker on its own observed ref and grounds future targets in the current decision', async () => {
    const prompts: string[] = [];
    const steps = [
      { step: 'click', ref: 'e10' }, { step: 'wait', signal: 'idle' }, { step: 'type', ref: 'e10', text: 'Porto' }, { step: 'wait', signal: 'idle' },
      { step: 'click', ref: 'e20' }, { step: 'wait', signal: 'idle' }, { step: 'type', ref: 'e20', text: 'Lisbon' }, { step: 'wait', signal: 'idle' },
    ];
    const tree = 'combobox "Pickup city" [e10]\ncombobox "Delivery city" [e20]';
    const plan = await planSteps(saying(JSON.stringify({ steps }), prompts), BROWSER_WORDS, input({ goal: 'set pickup to Porto and delivery to Lisbon', tree, text: 'Choose cities' }));
    expect(plan.ok && plan.value.steps).toEqual(steps);
    expect(prompts).toHaveLength(1);
    const p = prompts[0] ?? '';
    expect(p).toContain('This decision\'s Goal and current Tree are authoritative');
    expect(p).toContain('A label observed in one picker, dialog or stage is not evidence for another');
    expect(p).toContain('reuse the same observed opener ref in the type step');
    expect(p).toContain('only when the opener is covered or non-editable, and another editable field is focused inside a dialog');
    expect(p).toContain('Never guess a label or use a code step with guessed selectors');
    expect(p).toContain('Goal: set pickup to Porto and delivery to Lisbon');
    expect(p.endsWith(`Tree:\n${tree}\n\nWords:\nChoose cities`)).toBe(true);
  });

  it('plans two exact listbox selections on the observed controls in one decision', async () => {
    const prompts: string[] = [];
    const steps = [{ step: 'select', ref: 'e1', value: 'Porto' }, { step: 'select', ref: 'e2', value: 'Lisbon' }];
    const planned = await planSteps(saying(JSON.stringify({ steps }), prompts), BROWSER_WORDS, input({ goal: 'pickup Porto and deliver to Lisbon', tree: 'combobox "Pickup" [e1] · select by exact value\ncombobox "Delivery" [e2] · select by exact value' }));
    expect(planned.ok && planned.value.steps).toEqual(steps);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('explicitly associated listbox');
    expect(prompts[0]).toContain('do not precede it with click or type on that ref');
    expect(prompts[0]).toContain('dialog/grid/tree popups');
    expect(prompts[0]).toContain('current tree line says "select by exact value"');
    expect(prompts[0]).toContain('Without that marker, use click on an observed option ref');
  });

  it('offers the workflows that reached the goal elsewhere after the site memory and before what happened, as candidate plans never run blind (T9)', async () => {
    const prompts: string[] = [];
    const line = 'workflow “add a todo” — browser, learned on 2 sites (a.example, b.example): [{"step":"type","find":"New | Todo","text":"as the goal says"},{"step":"click","role":"button","find":"Add"}]';
    await planSteps(saying('{"steps":[]}', prompts), BROWSER_WORDS, input({ memory: ['the Add button is slow'], workflows: [line], before: { ran: [], failed: 'nothing', diff: [] } }));
    const p = prompts[0] ?? '';
    expect(p.indexOf('- the Add button is slow')).toBeLessThan(p.indexOf('Done elsewhere — workflows that reached this goal on other sites, each a candidate plan, none this page\'s own.'));
    expect(p).toContain('find its like on this page and name it by its ref. "as the goal says" is a text the goal gives. A path is on the site at hand. Plan from a workflow where this page fits it, from the page where it does not; never run one blind.\n- workflow “add a todo”');
    expect(p.indexOf(`- ${line}`)).toBeLessThan(p.indexOf('The last plan ran these steps'));
    expect(p.indexOf('The last plan ran these steps')).toBeLessThan(p.indexOf('Page: https://app.example/'));
  });

  it('retains an explicit observation boundary without changing older plans or accepting non-boolean flags', async () => {
    const prompts: string[] = [];
    const steps = [{ step: 'click', ref: 'e2' }, { step: 'wait', signal: 'idle' }];
    const plan = await planSteps(saying(JSON.stringify({ steps, observe: true }), prompts), BROWSER_WORDS, input());
    expect(plan).toEqual(ok({ steps, note: '', learned: '', observe: true }));
    expect(prompts[0]).toContain('end with a wait and add "observe":true to the plan');
    for (const observe of [false, undefined]) expect(BROWSER_WORDS.planned(JSON.stringify({ steps, observe }))).toEqual({ steps, note: '', learned: '' });
    expect(BROWSER_WORDS.planned(JSON.stringify({ steps, observe: 'yes' }))).toBeNull();
  });

  it('each press carries what it does as a field the planner fills, and a goal that pays says so in its plan: parsed on either hands, said by the rules, left off the step\'s words', () => {
    const plan = BROWSER_WORDS.planned('{"steps":[{"step":"click","ref":"e9","does":"changes","outcome":"the repository x/y is deleted for good"},{"step":"key","text":"Enter","does":"pays","outcome":"the order is sent"},{"step":"click","ref":"e2","does":"reads"},{"step":"click","ref":"e3","does":"spends"},{"step":"wait","signal":"idle"}],"pays":true}');
    expect(plan?.steps).toEqual([{ step: 'click', ref: 'e9', does: 'changes', outcome: 'the repository x/y is deleted for good' }, { step: 'key', text: 'Enter', does: 'pays', outcome: 'the order is sent' }, { step: 'click', ref: 'e2', does: 'reads' }, { step: 'click', ref: 'e3' }, { step: 'wait', signal: 'idle' }]);
    expect(plan?.steps.map(declaredOf)).toEqual(['changes', 'pays', 'reads', 'changes', 'changes']);
    expect(plan?.pays).toBe(true);
    expect(BROWSER_WORDS.planned('{"steps":[]}')?.pays).toBeUndefined();
    expect(plan?.steps.map(stepSaid)).toEqual(['click e9', 'key Enter', 'click e2', 'click e3', 'wait idle']);
    expect(DEVICE_WORDS.planned('{"steps":[{"step":"tap","ref":"e2","does":"pays"}],"pays":true}')).toEqual({ steps: [{ step: 'tap', ref: 'e2', does: 'pays' }], note: '', learned: '', pays: true });
    for (const w of [BROWSER_WORDS, DEVICE_WORDS]) expect(w.rules.filter((r) => r === DECLARE_RULE)).toHaveLength(1);
  });

  it('a hover is a step of the page\'s (T41): parsed, said by its target, listed in the rules', () => {
    expect(BROWSER_WORDS.planned('{"steps":[{"step":"hover","ref":"e3"},{"step":"wait","signal":"selector","value":"#sub"},{"step":"click","name":"Pricing","role":"link"}]}')?.steps.map(stepSaid)).toEqual(['hover e3', 'wait selector #sub', 'click "Pricing"']);
    // A secret type step (T43) is said as the word, never a value; its text is '' on the wire until the daemon fills it.
    expect(BROWSER_WORDS.planned('{"steps":[{"step":"type","ref":"e4","secret":"password"}]}')?.steps.map(stepSaid)).toEqual(['type e4 (filled a secret: the kept password)']);
    expect(BROWSER_WORDS.rules.some((r) => r.includes('hover {ref}'))).toBe(true);
    expect(DEVICE_WORDS.planned('{"steps":[{"step":"hover","ref":"e3"}]}')).toBeNull();
  });

  it('asks once more when the answer is not the schema, then gives up; a model error is the error', async () => {
    let n = 0;
    const flaky = (): Promise<ReturnType<typeof ok<string>>> => {
      n += 1;
      return Promise.resolve(ok(n === 1 ? 'I would click Add.' : '{"steps":[{"step":"click","name":"Add","role":"button"}]}'));
    };
    const second = await planSteps(flaky, BROWSER_WORDS, input());
    expect(second.ok && second.value.steps).toEqual([{ step: 'click', name: 'Add', role: 'button' }]);
    expect(n).toBe(2);
    const never = await planSteps(saying('nope'), BROWSER_WORDS, input());
    expect(never).toEqual({ ok: false, error: 'the planner did not answer with a step program' });
    const down = await planSteps(() => Promise.resolve(err('no session')), BROWSER_WORDS, input());
    expect(down).toEqual({ ok: false, error: 'the planner did not answer: no session' });
    const wide = await planSteps(saying(`{"steps":${JSON.stringify(Array.from({ length: 26 }, () => ({ step: 'key', text: 'Tab' })))}}`), BROWSER_WORDS, input());
    expect(wide.ok).toBe(false);
  });

  // The planner saw the first 4,000 characters of a page's words and nothing said there were more.
  it('says how much of the page\'s words, the person\'s words, the memory and the last diff it is shown, where any is left out', async () => {
    const prompts: string[] = [];
    const text = `${'a row of the table 😀\n'.repeat(250)}the total is 42`;
    const diff = Array.from({ length: 45 }, (_, i) => `+ row ${String(i)}`);
    await planSteps(saying('{"steps":[]}', prompts), BROWSER_WORDS, input({ text, said: 's'.repeat(5000), memory: Array.from({ length: 8 }, (_, i) => `fact ${String(i)}`), before: { ran: [], failed: 'stuck', diff } }));
    const p = prompts[0] ?? '';
    const words = p.slice(p.indexOf('Words:\n') + 'Words:\n'.length);
    expect(words.length).toBeLessThanOrEqual(4000);
    expect(words.split('\n').at(-1)).toBe(`[3938 of ${String(text.length)} characters shown; the rest is not shown here]`);
    expect([text.startsWith(words.split('\n[')[0] ?? 'no'), p.isWellFormed()]).toEqual([true, true]);
    expect(p).toContain('of 5000 characters shown; the rest is not shown here]\nDo what these words ask');
    expect(p).toContain('- fact 5\n- [6 of 8 lines shown; the rest is not shown here]');
    expect(p).toContain('+ row 39\n[40 of 45 changed lines shown; the tree below is the screen as it is now]');
    // A page that fits is shown as it is.
    await planSteps(saying('{"steps":[]}', prompts), BROWSER_WORDS, input({ text: 'Todos' }));
    expect(prompts[1]?.endsWith('Words:\nTodos')).toBe(true);
  });

  it('tells a check from a goal, and a re-plan what happened', async () => {
    const prompts: string[] = [];
    await planSteps(saying('{"steps":[]}', prompts), BROWSER_WORDS, input({ kind: 'check', before: { ran: [{ step: 'click', ref: 'e2' }], failed: 'wait idle: idle did not come within 5000 ms', diff: ['+ button "Retry" [e3]'] } }));
    const p = prompts[0] ?? '';
    expect(p).toContain('claim to check');
    expect(p).toContain('The last plan ran these steps:\n{"step":"click","ref":"e2"}');
    expect(p).toContain('Then it stopped: wait idle: idle did not come within 5000 ms');
    expect(p).toContain('+ button "Retry" [e3]');
    expect(p.indexOf('Then it stopped')).toBeLessThan(p.indexOf('Page: https://app.example/'));
  });
});

describe('stepSaid', () => {
  it('says each step in one line, a patched step with both its ref and its words', () => {
    expect(stepSaid({ step: 'click', ref: 'e7' })).toBe('click e7');
    expect(stepSaid({ step: 'click', ref: 'e7', name: 'Save', role: 'button' })).toBe('click e7 "Save"');
    expect(stepSaid({ step: 'type', name: 'Email', text: 'a@b.c' })).toBe('type "Email" "a@b.c"');
    expect(stepSaid({ step: 'select', ref: 'e2', value: 'Dark' })).toBe('select e2 "Dark"');
    expect(stepSaid({ step: 'scroll', dir: 'down' })).toBe('scroll down');
    expect(stepSaid({ step: 'key', text: 'Enter' })).toBe('key Enter');
    expect(stepSaid({ step: 'dialog', answer: 'accept' })).toBe('dialog accept');
    expect(stepSaid({ step: 'dialog', answer: 'accept', text: 'Ada' })).toBe('dialog accept "Ada"');
    expect(stepSaid({ step: 'wait', signal: 'route', value: '/home' })).toBe('wait route /home');
    expect(stepSaid({ step: 'wait', signal: 'idle' })).toBe('wait idle');
    expect(stepSaid({ step: 'expect', fact: 'count', value: 'li', n: 3 })).toBe('expect count li ×3');
    expect(stepSaid({ step: 'navigate', url: 'https://x.example/' })).toBe('navigate https://x.example/');
    expect(stepSaid({ step: 'ask', what: 'the password', for: 'login' })).toBe('ask the password');
  });
});

describe('captionOf', () => {
  it('says a batch without its waits, an address by its path, a kept secret by its key — and a batch of waits as nothing', () => {
    expect(captionOf([{ step: 'navigate', url: 'http://127.0.0.1:5173/orders?tab=2' }])).toBe('open /orders?tab=2');
    expect(captionOf([{ step: 'navigate', url: 'http://127.0.0.1:5173' }])).toBe('open /');
    expect(captionOf([{ step: 'click', role: 'tab', name: 'Pending' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Ada' }])).toBe('click "Pending" · expect text Ada');
    expect(captionOf([{ step: 'type', ref: 'e4', text: '', secret: 'password' }])).toBe('type e4 (filled a secret: the kept password)');
    expect(captionOf([{ step: 'wait', signal: 'quiet' }])).toBe('');
  });
});
