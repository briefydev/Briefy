import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { answeredElsewhere, refusal, type Elsewhere } from './answered-elsewhere.js';
import type { Answer, Fact, Step } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;

const click: Step = { step: 'click', ref: 'f2.e3' }, wait: Step = { step: 'wait', signal: 'text', value: 'Sent', timeoutMs: 1000 };
const steps: readonly Step[] = [click, wait, { step: 'expect', fact: 'text', value: 'Sent' }];
const refused = (o: Partial<RunAnswer> = {}): RunAnswer => refusal({ of: 'run', done: 1, error: 'step 2 wait: no "Sent"', facts: [], untrusted: 0, ...o }, { frame: 2, since: 0 });
const ran = (o: Partial<RunAnswer> = {}): RunAnswer => ({ of: 'run', done: 1, error: '', facts: [], ...o });
const heard = (fact: Fact, frame?: number) => ({ tabId: 7, fact, ...(frame === undefined ? {} : { frame }) });
const route: Fact = { kind: 'route', data: { url: 'http://page/next' } }, idle: Fact = { kind: 'idle', data: { ms: 0 } };
const asked = (o: { readonly holds?: readonly number[]; readonly heard?: Elsewhere['heard'] } = {}) => {
  const tried: number[] = [];
  const e: Elsewhere = {
    tabId: 7, heard: o.heard ?? [], frames: () => [0, 2, 5],
    tried: (_s, f) => { tried.push(f); return Promise.resolve(ok(ran({ error: o.holds?.includes(f) === true ? '' : 'no "Sent"' }))); },
    onward: () => Promise.resolve(ok(ran({ done: 1 }))),
  };
  return { e, tried };
};

describe('a click its runner calls unanswered, judged by the page\'s other documents', () => {
  it('goes on there, unpressed, where the failed check holds in another document', async () => {
    const { e, tried } = asked({ holds: [0] });
    expect(await answeredElsewhere(steps, refused(), 0, e)).toEqual(ok({ of: 'run', done: 3, error: '', facts: [] }));
    expect(tried).toEqual([0]);
  });

  it('gives the failure back as it stands, unpressed, where another document raised a fact of an answer', async () => {
    const { e, tried } = asked({ heard: [heard(route)] });
    expect(await answeredElsewhere(steps, refused(), 0, e)).toEqual(ok({ of: 'run', done: 1, error: 'step 2 wait: no "Sent"', facts: [] }));
    expect(tried).toEqual([0, 5]);
  });

  it('presses as before where nothing anywhere answered, or only the click\'s own frame did', async () => {
    expect(await answeredElsewhere(steps, refused(), 0, asked().e)).toBeNull();
    expect(await answeredElsewhere(steps, refused(), 0, asked({ heard: [heard(route, 2), heard(idle)] }).e)).toBeNull();
  });

  it('tries no other wait or check elsewhere, and presses it where no fact was raised', async () => {
    for (const failed of [{ step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'dialog', value: 'closed' }] as const) {
      const { e, tried } = asked({ holds: [0, 5] });
      expect([await answeredElsewhere([click, failed], refused(), 0, e), tried]).toEqual([null, []]);
    }
  });

  it('judges no hover, no press the site refuses to a script, and no answer whose run was not kept', async () => {
    const hover: readonly Step[] = [{ step: 'hover', ref: 'f2.e3' }, wait];
    const { e } = asked({ holds: [0] });
    expect(await answeredElsewhere(hover, refused(), 0, e)).toBeNull();
    expect(await answeredElsewhere(steps, refused({ real: true }), 0, e)).toBeNull();
    expect(await answeredElsewhere(steps, ran({ untrusted: 0 }), 0, e)).toBeNull();
  });
});
