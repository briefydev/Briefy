import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import type { PlanStep } from './plan.js';
import { byWords, filledSteps, routineFor, routineOf, type Source } from './routines.js';
import { workerDrive } from './worker.js';
import { goalToolReply } from '../workers/browser-tool.js';

const FLIGHTS: Source = {
  goal: 'search one-way flights from Zürich to London and show the results',
  steps: [
    { step: 'click', name: 'Round trip', role: 'combobox' },
    { step: 'click', name: 'One way', role: 'option' },
    { step: 'type', name: 'Where from?', role: 'combobox', text: 'Zürich' },
    { step: 'wait', signal: 'text', value: 'Zürich' },
    { step: 'click', name: 'Zürich, Switzerland', role: 'option' },
    { step: 'type', name: 'Where to?', role: 'combobox', text: 'London' },
    { step: 'click', name: 'London, United Kingdom', role: 'option' },
    { step: 'click', name: 'Search', role: 'button' },
    { step: 'wait', signal: 'route' },
    { step: 'expect', fact: 'text', value: 'London' },
  ],
};
const noCall = () => Promise.resolve(ok('{"routine": 0}'));

describe('routines', () => {
  it('a kept flow is a routine with the texts its goal spelled and its steps typed as blanks, in the goal\'s order', () => {
    const r = routineOf(FLIGHTS);
    expect(r?.values).toEqual(['Zürich', 'London']);
    expect(r?.shape).toBe('search one-way flights from {1} to {2} and show the results');
    // Nothing typed that the goal spells, or a goal that is all blank: no routine.
    expect(routineOf({ goal: 'open my feed', steps: [{ step: 'click', name: 'Feed', role: 'link' }] })).toBeNull();
    expect(routineOf({ goal: 'London', steps: [{ step: 'type', name: 'q', text: 'London' }] })).toBeNull();
    // A password is never a blank.
    expect(routineOf({ goal: 'log in as ada', steps: [{ step: 'type', name: 'User', text: 'ada' }, { step: 'type', name: 'Password', text: '', secret: 'password' }] })?.values).toEqual(['ada']);
  });

  it('matches a goal of its kind by its words, and nothing more or less', () => {
    const r = routineOf(FLIGHTS);
    if (r === null) throw new Error('no routine');
    expect(byWords(r, 'Search one-way flights from Paris to Rome and show the results.')).toEqual(['Paris', 'Rome']);
    expect(byWords(r, 'search one-way flights from Paris to Rome and book the cheapest')).toBeNull();
    expect(byWords(r, 'search round-trip flights from Paris to Rome and show the results')).toBeNull();
  });

  it('fills the blanks: the typed text, the option by the new value alone, the waited and checked words', () => {
    const r = routineOf(FLIGHTS);
    if (r === null) throw new Error('no routine');
    const steps = filledSteps(r, ['Paris', 'Rome']);
    expect(steps.filter((s): s is Extract<PlanStep, { step: 'type' }> => s.step === 'type').map((s) => s.text)).toEqual(['Paris', 'Rome']);
    expect(steps.filter((s) => s.step === 'click' && s.role === 'option').map((s) => ('name' in s ? s.name : ''))).toEqual(['One way', 'Paris', 'Rome']);
    expect(steps.find((s): s is Extract<PlanStep, { step: 'expect' }> => s.step === 'expect')?.value).toBe('Rome');
    expect(steps.find((s): s is Extract<PlanStep, { step: 'wait' }> => s.step === 'wait' && s.signal === 'text')?.value).toBe('Paris');
  });

  it('asks the small call only when the words did not match, only among near routines, and takes only a whole answer', async () => {
    let asked = '';
    const said = (answer: string) => (prompt: string) => { asked = prompt; return Promise.resolve(ok(answer)); };
    const words = await routineFor('search one-way flights from Paris to Rome and show the results', [FLIGHTS], noCall);
    expect(words?.how).toBe('words');
    const chosen = await routineFor('find one-way flights Paris → Rome and show results', [FLIGHTS], said('{"routine": 1, "values": ["Paris", "Rome"]}'));
    expect(chosen?.how).toBe('chosen');
    expect(asked).toContain('1. search one-way flights from {1} to {2} and show the results');
    const worker = workerDrive();
    const handed = await worker.run(async () => {
      const filled = await routineFor('find one-way flights Paris → Rome and show results', [FLIGHTS], worker.once);
      return filled === null ? 'no routine' : `${filled.how}: ${filled.values.join(' → ')}`;
    });
    expect(handed).toContain('1. search one-way flights from {1} to {2} and show the results');
    expect((await worker.answer('1', '{"routine":1,"values":["Paris","Rome"]}')).content).toEqual([{ type: 'text', text: 'chosen: Paris → Rome' }]);
    expect(goalToolReply(handed).workerDrive).toBe(true);
    expect(await routineFor('find one-way flights Paris → Rome and show results', [FLIGHTS], said('{"routine": 1, "values": ["Paris"]}'))).toBeNull();
    expect(await routineFor('find one-way flights Paris → Rome and show results', [FLIGHTS], said('{"routine": 0}'))).toBeNull();
    asked = '';
    expect(await routineFor('open my messages', [FLIGHTS], said('{"routine": 1, "values": ["a", "b"]}'))).toBeNull();
    expect(asked).toBe('');
  });

  it('a routine whose goal ended on an address with its blanks in it goes there straight, the new values written as the site wrote them', async () => {
    const shop: Source = { goal: 'search the shop for usb c cable', ended: 'https://shop.example/s?k=usb+c+cable&ref=nb', steps: [{ step: 'type', name: 'Search', role: 'searchbox', text: 'usb c cable' }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'route' }, { step: 'expect', fact: 'text', value: 'usb c cable' }] };
    const f = await routineFor('search the shop for hdmi cable', [shop], noCall);
    expect(f?.direct).toBe(true);
    expect(f?.steps).toEqual([{ step: 'navigate', url: 'https://shop.example/s?k=hdmi+cable&ref=nb' }, { step: 'expect', fact: 'text', value: 'hdmi cable' }]);
    // Lower-cased and encoded, as the site wrote it.
    const town: Source = { goal: 'weather in Zürich today', ended: 'https://w.example/city/z%C3%BCrich', steps: [{ step: 'type', name: 'City', text: 'Zürich' }, { step: 'key', text: 'Enter' }] };
    expect((await routineFor('weather in São Paulo today', [town], noCall))?.steps[0]).toEqual({ step: 'navigate', url: 'https://w.example/city/s%C3%A3o%20paulo' });
    // An address that does not carry the words: the steps, as before.
    const coded: Source = { ...FLIGHTS, ended: 'https://www.google.com/travel/flights/search?tfs=CBwQAhoeEgoyMDI2' };
    expect((await routineFor('search one-way flights from Paris to Rome and show the results', [coded], noCall))?.direct).toBe(false);
  });
});

