import { describe, expect, it } from 'vitest';
import type { Look } from './hands.js';
import { failedKind, heal, lineOf, nearWords, repeatKey, whyLine, type Obstacle } from './heal.js';
import type { Ref } from '../browser/protocol.js';

const look = (lines: readonly string[], fingerprint: string): Look => ({ kept: { tabId: 1, route: 0, routes: {}, refs: [], lines, fingerprint }, diff: [], text: '', title: '', where: 'https://app.example/' });
const first = look(['button "Start" [e1]', 'button "Continue" [e2]'], 'aaaa');
const moved = look(['button "Continue" [e3]', 'button "Start" [e4]'], 'bbbb');
const obstacle = (over: Partial<Obstacle> = {}): Obstacle => ({ step: { step: 'click', ref: 'e2' }, error: 'e2 is stale', kind: 'failed', before: first, now: first, written: first, goal: 'press Continue', visited: new Set(['https://app.example/']), tried: new Set(), mayReplan: true, ...over });

describe('heal', () => {
  it('climbs one way: re-read when the page moved, text match from the tree the plan was written on, choose (T47), direct URL, re-plan, report', () => {
    expect(heal(obstacle({ now: moved }))).toEqual({ rung: 're-read' });
    expect(heal(obstacle({ now: moved, tried: new Set(['re-read']) }))).toEqual({ rung: 'text match', step: { step: 'click', ref: 'e2', role: 'button', name: 'Continue' } });
    expect(heal(obstacle({ before: moved, now: moved }))).toEqual({ rung: 'text match', step: { step: 'click', ref: 'e2', role: 'button', name: 'Continue' } });
    expect(heal(obstacle({ tried: new Set(['re-read', 'text match']) }))).toEqual({ rung: 'choose', step: { step: 'click', ref: 'e2' } });
    expect(heal(obstacle({ tried: new Set(['re-read', 'text match', 'choose']), goal: 'press Continue on https://app.example/next' }))).toEqual({ rung: 'direct URL', url: 'https://app.example/next' });
    expect(heal(obstacle({ tried: new Set(['re-read', 'text match', 'choose']) }))).toEqual({ rung: 're-plan' });
    expect(heal(obstacle({ tried: new Set(['re-read', 'text match', 'choose', 're-plan']) }))).toEqual({ rung: null, why: 'e2 is stale' });
    expect(heal(obstacle({ tried: new Set(['re-read', 'text match', 'choose']), mayReplan: false }))).toEqual({ rung: null, why: 'e2 is stale' });
  });

  it('does not re-read, re-name or choose for a page that would not move, nor for a step that names no element; a step named already, or by a ref the tree never had, goes to choose', () => {
    expect(heal(obstacle({ kind: 'stuck', now: moved, error: 'stuck' }))).toEqual({ rung: 're-plan' });
    expect(heal(obstacle({ step: { step: 'wait', signal: 'idle' }, error: 'idle did not come' }))).toEqual({ rung: 're-plan' });
    expect(heal(obstacle({ step: { step: 'click', ref: 'e2', name: 'Continue' } }))).toEqual({ rung: 'choose', step: { step: 'click', ref: 'e2', name: 'Continue' } });
    expect(heal(obstacle({ step: { step: 'click', ref: 'e9' } }))).toEqual({ rung: 'choose', step: { step: 'click', ref: 'e9' } });
    expect(heal(obstacle({ step: { step: 'click', ref: 'e9' }, tried: new Set(['choose']) }))).toEqual({ rung: 're-plan' });
  });
});

describe('a covered element (T37): re-read once for a banner on its way out, then straight to the re-plan', () => {
  const covered = (over: Partial<Obstacle> = {}): Obstacle => obstacle({ error: 'step 1 click: e2 is covered by dialog "Cookies" [e9]', kind: 'covered', goal: 'press Continue on https://app.example/next', ...over });
  it('is told apart by the runner\'s own word', () => {
    expect(failedKind('step 1 click: e2 is covered by dialog "Cookies" [e9]')).toBe('covered');
    expect(failedKind('step 1 click: e2 is stale: the page no longer has it')).toBe('failed');
    expect(failedKind('step 2 wait: idle did not come within 5000 ms')).toBe('failed');
  });
  it('re-reads when the page moved, and never names the step by its words nor goes by URL', () => {
    expect(heal(covered({ now: moved }))).toEqual({ rung: 're-read' });
    expect(heal(covered({ now: moved, tried: new Set(['re-read']) }))).toEqual({ rung: 're-plan' });
    // The page as it was: the element is there and named right, so its words find it under the same cover.
    expect(heal(covered())).toEqual({ rung: 're-plan' });
    expect(heal(covered({ tried: new Set(['re-read', 're-plan']) }))).toEqual({ rung: null, why: 'step 1 click: e2 is covered by dialog "Cookies" [e9]' });
    expect(heal(covered({ mayReplan: false }))).toEqual({ rung: null, why: 'step 1 click: e2 is covered by dialog "Cookies" [e9]' });
    // The same obstacle as a plain failure climbs the whole ladder — text match, then the URL the goal names.
    expect(heal(covered({ kind: 'failed' }))).toEqual({ rung: 'text match', step: { step: 'click', ref: 'e2', role: 'button', name: 'Continue' } });
    expect(heal(covered({ kind: 'failed', tried: new Set(['re-read', 'text match']) }))).toEqual({ rung: 'choose', step: { step: 'click', ref: 'e2' } });
    expect(heal(covered({ kind: 'failed', tried: new Set(['re-read', 'text match', 'choose']) }))).toEqual({ rung: 'direct URL', url: 'https://app.example/next' });
  });
});

describe('a changed target requires a fresh plan instead of a refreshed guard', () => {
  const changed = (over: Partial<Obstacle> = {}): Obstacle => obstacle({ error: 'step 3 click: e2 changed since it was read: name "Save" → "Saving…"', kind: 'changed', goal: 'press Continue on https://app.example/next', ...over });
  it('is told apart by the runner\'s own word', () => {
    expect(failedKind('step 3 click: e2 changed since it was read: name "Save" → "Saving…"')).toBe('changed');
    expect(failedKind('step 1 click: e2 is covered by dialog "Cookies" [e9]')).toBe('covered');
  });
  it('replans on the guard\'s evidence even when the fingerprint is unchanged, with no locator or URL fallback', () => {
    expect(heal(changed())).toEqual({ rung: 're-plan' });
    expect(heal(changed({ now: moved }))).toEqual({ rung: 're-plan' });
    expect(heal(changed({ tried: new Set(['re-read']) }))).toEqual({ rung: 're-plan' });
    expect(heal(changed({ tried: new Set(['re-read', 'text match']) }))).toEqual({ rung: 're-plan' });
    expect(heal(changed({ tried: new Set(['re-read', 'text match', 'choose']) }))).toEqual({ rung: 're-plan' });
    expect(heal(changed({ tried: new Set(['re-read', 'text match', 'choose', 'direct URL']) }))).toEqual({ rung: 're-plan' });
    // The same page, as a plain failure: no re-read without a moved fingerprint.
    expect(heal(changed({ kind: 'failed' }))).toEqual({ rung: 'text match', step: { step: 'click', ref: 'e2', role: 'button', name: 'Continue' } });
  });
  it('stops with the original change when the recovery decision is exhausted', () => {
    const hit = changed();
    expect(heal({ ...hit, mayReplan: false })).toEqual({ rung: null, why: hit.error });
    expect(heal({ ...hit, tried: new Set(['re-plan']) })).toEqual({ rung: null, why: hit.error });
  });
});

describe('nearWords (T8: a kept flow\'s step by its words, on a page that renamed the element)', () => {
  const ref = (name: string, role = 'button'): Ref => ({ ref: `e${name.length.toString()}`, role, name, box: { x: 0, y: 0, w: 1, h: 1 } });
  const on = (refs: readonly Ref[]): Look => ({ ...first, kept: { ...first.kept, refs } });
  it('patches the step to the one element of its role that shares a word, and refuses none, several, or the same name', () => {
    expect(nearWords({ step: 'click', role: 'button', name: 'Save changes' }, on([ref('Save'), ref('Cancel')]))).toEqual({ step: 'click', role: 'button', name: 'Save' });
    expect(nearWords({ step: 'click', role: 'button', name: 'Continue now' }, on([ref('Continue'), ref('Continue', 'link')]))).toEqual({ step: 'click', role: 'button', name: 'Continue' });
    // Any role when the step names none.
    expect(nearWords({ step: 'click', name: 'Continue now' }, on([ref('Continue', 'link')]))).toEqual({ step: 'click', role: 'link', name: 'Continue' });
    // Two that share a word: a guess between them is the loop the ladder refuses.
    expect(nearWords({ step: 'click', role: 'button', name: 'Save changes' }, on([ref('Save'), ref('Save all')]))).toBeNull();
    expect(nearWords({ step: 'click', role: 'button', name: 'Continue' }, on([ref('Next')]))).toBeNull();
    expect(nearWords({ step: 'click', role: 'button', name: 'Continue' }, on([ref('Continue')]))).toBeNull();
    expect(nearWords({ step: 'click', ref: 'e2' }, on([ref('Continue')]))).toBeNull();
  });
  it('is the text match rung for a step by its words that failed, after re-read', () => {
    const page = on([ref('Save')]);
    expect(heal(obstacle({ step: { step: 'click', role: 'button', name: 'Save changes' }, error: 'nothing called button "Save changes"', before: page, now: page, written: page }))).toEqual({ rung: 'text match', step: { step: 'click', role: 'button', name: 'Save' } });
    expect(heal(obstacle({ step: { step: 'click', role: 'button', name: 'Publish' }, error: 'nothing called it', before: page, now: page, written: page }))).toEqual({ rung: 'choose', step: { step: 'click', role: 'button', name: 'Publish' } });
    expect(heal(obstacle({ step: { step: 'click', role: 'button', name: 'Publish' }, error: 'nothing called it', before: page, now: page, written: page, tried: new Set(['choose']) })).rung).toBe('re-plan');
  });
});

describe('lineOf · repeatKey · whyLine', () => {
  it('finds a ref\'s line, keys a batch by its acts alone, and says the stop in one line', () => {
    expect(lineOf(first, 'e2')).toBe('button "Continue" [e2]');
    expect(lineOf(first, 'e9')).toBeNull();
    expect(lineOf(first, undefined)).toBeNull();
    const acts = repeatKey('https://a/', 'aaaa', [{ step: 'click', ref: 'e1' }, { step: 'wait', signal: 'idle' }]);
    expect(acts).toBe('https://a/|aaaa|click e1');
    expect(repeatKey('https://a/', 'aaaa', [{ step: 'click', ref: 'e1' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'x' }])).toBe(acts);
    expect(repeatKey('https://a/', 'bbbb', [{ step: 'click', ref: 'e1' }])).not.toBe(acts);
    expect(whyLine('e2 is stale', ['re-read', 'text match'], 12_400)).toBe('e2 is stale — tried re-read · text match in 12 s');
    expect(whyLine('the planner said nothing', [], 400)).toBe('the planner said nothing — tried nothing else in 0 s');
  });
});
