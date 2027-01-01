// A phone registered at Briefy's own terminal answers a card of work that runs as the user, with a signature for that card.
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NOT_SEVERAL } from '../core/card-words.js';
import { writeConfig } from '../core/config.js';
import type { Stamped } from '../core/events.js';
import { notAnswered, type Who } from '../core/hello.js';
import { paths } from '../core/paths.js';
import { answerBytes, codeOf, commitOf } from '../core/phone-key.js';
import { phonesKept } from '../core/phones-kept.js';
import type { RelayAnswer } from '../core/relay.js';
import { toBase64Url } from '../core/seal.js';
import { offlineFront } from '../harness/fixture.js';
import { handlersFor } from '../harness/handlers.js';
import { answerOf, TEST_TOKENS } from '../harness/relay-fixture.js';
import { askPerson } from '../tools/ask_user.js';
import { toolCtx } from '../tools/fixture.js';
import { until } from '../workers/fixture.js';
import { signerOf } from './phone-card.js';
import { phoneKeys } from './phone-keys.js';

const MAC = 'mac-1', A = 'A'.repeat(43), WAIT_MS = 5000;
/** Registered then, a phone comes before every card of a case; registered at `LATER`, after them. */
const EARLY = 1_000_000, LATER = 9_000_000_000_000;
const HERE = notAnswered('program', { here: true });
const wholeSchema = z.object({ text: z.string(), options: z.array(z.string()), kind: z.string(), n: z.string(), several: z.literal(true).optional() });
type Whole = z.infer<typeof wholeSchema>;
type Asks = NonNullable<Parameters<Stand['raise']>[0]>;
type Signed = { readonly keyId: string; readonly sig: string };
type Phone = { readonly name: string; readonly key: string; readonly keyId: string; readonly sign: (bytes: Uint8Array<ArrayBuffer>) => Promise<string> };

const phoneNamed = async (name: string): Promise<Phone> => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const point = await crypto.subtle.exportKey('raw', publicKey);
  return {
    name, key: toBase64Url(new Uint8Array(point)), keyId: toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', point))),
    sign: async (bytes) => toBase64Url(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, bytes))),
  };
};

const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });

const COMMAND = 'git push origin main\n/merge 3 ^Q';
const PUSH = { here: true, kind: 'permission', input: { command: COMMAND }, detail: { who: 'w1', run: 'git push', reach: 'shell on this machine', reversible: false } } as const;

const stand = async () => {
  const front = await offlineFront(), { handlers } = handlersFor(front), { asker, store } = front, seen: Stamped[] = [];
  stops.push(front.stop);
  front.bus.subscribe((e) => { seen.push(e); });
  await writeConfig(paths.config, ({ relay }) => ({ relay: { ...relay, id: MAC } }));
  let clock = EARLY;
  const keys = phoneKeys({ store, ask: asker.ask, cards: asker.pending, changed: () => undefined, log: () => undefined, now: () => clock });
  const dial = { url: '', id: MAC, ...TEST_TOKENS, token: '', bus: front.bus, log: () => undefined, route: keys.route(MAC, (method) => handlers.get(method) ?? null) };
  const call = (method: string, params: unknown): Promise<RelayAnswer> => answerOf(dial, { id: method, method, params });
  const up = () => asker.pending();
  const type = (questionId: string, answer: string, who: Who = 'here') => handlers.get('question.answer')?.({ questionId, answer }, undefined, () => Promise.resolve(who));
  const offer = async (p: Phone): Promise<string> => {
    const { result } = await call('phone.key', { step: 'offer', name: p.name, key: p.key, commit: await commitOf(A) });
    return z.object({ b: z.string() }).parse(result).b;
  };
  const open = (p: Phone, a = A): Promise<RelayAnswer> => call('phone.key', { step: 'open', keyId: p.keyId, a });
  /** The offer made and opened: the card at the terminal, and the digits the phone shows. */
  const offered = async (p: Phone): Promise<{ readonly code: string; readonly card: string }> => {
    const b = await offer(p);
    expect(await open(p)).toMatchObject({ result: { state: 'waiting' } });
    return { code: await codeOf({ daemonId: MAC, key: p.key, a: A, b }), card: up().at(-1)?.questionId ?? '' };
  };
  const state = async (p: Phone): Promise<unknown> => (await call('phone.key', { step: 'state', keyId: p.keyId })).result;
  const register = async (p: Phone): Promise<void> => {
    const { code, card } = await offered(p);
    expect(await type(card, code)).toMatchObject({ ok: true });
    await until(() => phonesKept(store).some((k) => k.keyId === p.keyId && k.at === clock), WAIT_MS);
  };
  const raise = (extra: Parameters<typeof asker.ask>[2] = PUSH, options: readonly string[] = ['allow', 'deny', 'always']): { readonly id: string; readonly said: Promise<string> } => {
    const said = asker.ask('w1: run: git push', options, extra);
    return { id: up().at(-1)?.questionId ?? '', said };
  };
  const read = (p: Phone, questionId: string): Promise<RelayAnswer> => call('card.whole', { questionId, keyId: p.keyId });
  const whole = async (p: Phone, id: string): Promise<Whole> => wholeSchema.parse((await read(p, id)).result);
  const signed = async (p: Phone, id: string, { text, kind, n }: Whole, answer: string | readonly string[]): Promise<Signed> =>
    ({ keyId: p.keyId, sig: await p.sign(await answerBytes({ daemonId: MAC, keyId: p.keyId, repo: up().find((c) => c.questionId === id)?.repo ?? '', questionId: id, kind, n, text, said: typeof answer === 'string' ? ['one', answer] : ['several', String(answer.length), ...answer] })) });
  const send = (questionId: string, answer: string, by?: Signed): Promise<RelayAnswer> => call('question.answer', { questionId, answer, ...(by === undefined ? {} : { signed: by }) });
  const sendList = (questionId: string, picked: readonly string[], by: Signed): Promise<RelayAnswer> => call('question.answer', { questionId, answer: '', picked, signed: by });
  return { front, handlers, keys, seen, call, up, type, offer, open, offered, state, register, raise, read, whole, signed, send, sendList, kept: () => phonesKept(store), at: (ms: number) => { clock = ms; } };
};
type Stand = Awaited<ReturnType<typeof stand>>;
/** A phone registered before the cards of the case. */
const registered = async (): Promise<{ readonly s: Stand; readonly p: Phone }> => {
  const s = await stand(), p = await phoneNamed('Pocket');
  await s.register(p);
  return { s, p };
};
/** The phone was told where the card is answered, and the card is still up. */
const refused = (s: Stand, id: string, answer: RelayAnswer): void => {
  expect([answer.error, s.up().some((c) => c.questionId === id)]).toEqual([HERE, true]);
};

describe('what a phone receives of a card', () => {
  it('says what each answer it offers does, keyed by those answers alone', async () => {
    const { s, p } = await registered(), until = '2027-01-06T12:00:00.000Z';
    const { id } = s.raise({ ...PUSH, effects: { allow: { does: 'once' }, deny: { does: 'none' }, always: { does: 'lasting', until } } });
    const got = z.object({ options: z.array(z.string()), effects: z.record(z.string(), z.unknown()) }).parse((await s.read(p, id)).result);
    expect([got.options, got.effects]).toEqual([['allow', 'deny'], { allow: { does: 'once' }, deny: { does: 'none' } }]);
  });
});

describe('registering a phone', () => {
  it('takes the six digits at Briefy’s own terminal alone, on every mode, and the phone reads where it stands', async () => {
    const s = await stand(), p = await phoneNamed(' Pocket\n');
    expect(await s.state(p)).toEqual({ state: 'none' });
    const { code, card } = await s.offered(p);
    expect(s.up().at(-1)?.text).toContain('Let the phone “Pocket” answer');
    expect(JSON.stringify(s.up())).not.toContain(code);
    for (const who of ['program', 'window', 'child'] as const) expect(await s.type(card, code, who)).toMatchObject({ ok: false });
    refused(s, card, await s.send(card, code));
    expect([s.front.asker.unask({ here: true }), await s.state(p)]).toEqual([0, { state: 'waiting' }]);
    await s.type(card, code);
    await until(() => s.kept().length === 1, WAIT_MS);
    expect([await s.state(p), s.kept()]).toEqual([{ state: 'registered' }, [{ name: 'Pocket', key: p.key, keyId: p.keyId, at: EARLY }]]);
  });

  it('ends at a wrong code: the right one after it is refused, and so is a second opening', async () => {
    const s = await stand(), p = await phoneNamed('Pocket'), { code, card } = await s.offered(p);
    await s.type(card, code === '000000' ? '000001' : '000000');
    expect(await s.type(card, code)).toMatchObject({ ok: false });
    expect([await s.state(p), s.kept()]).toEqual([{ state: 'none' }, []]);
    expect((await s.open(p)).error).toContain('no open offer');
  });

  it('ends at a number the phone had not committed to, with no card', async () => {
    const s = await stand(), p = await phoneNamed('Pocket');
    await s.offer(p);
    for (const a of ['B', A]) expect((await s.open(p, a)).error).toContain('no open offer');
    expect(s.up()).toEqual([]);
  });

  it('is over after two minutes, before the opening and at the card', async () => {
    const s = await stand(), p = await phoneNamed('Pocket'), { code, card } = await s.offered(p);
    s.at(EARLY + 120_000);
    await s.type(card, code);
    expect([await s.state(p), s.kept()]).toEqual([{ state: 'none' }, []]);
    await s.offer(p);
    s.at(EARLY + 240_000);
    expect((await s.open(p)).error).toContain('no open offer');
  });

  it('gives way to a newer offer, whose card alone is up', async () => {
    const s = await stand();
    await s.offered(await phoneNamed('First'));
    const { card } = await s.offered(await phoneNamed('Second'));
    expect(s.up().map((c) => [c.questionId, c.text.includes('Second')])).toEqual([[card, true]]);
  });

  it('is no method of the socket, and a phone is removed at Briefy’s own terminal alone', async () => {
    const { s, p } = await registered();
    expect([s.handlers.has('phone.key'), s.handlers.has('card.whole')]).toEqual([false, false]);
    const remove = (who: Who) => s.keys.remove({ keyId: p.keyId }, undefined, () => Promise.resolve(who));
    for (const who of ['program', 'child', 'window'] as const) expect(await remove(who)).toMatchObject({ ok: false });
    expect((await s.call('phone.remove', { keyId: p.keyId })).error).toContain('not something a phone may do');
    expect(s.kept()).toHaveLength(1);
    expect([await remove('here'), await s.state(p)]).toMatchObject([{ ok: true }, { state: 'none' }]);
  });

  it('is offered in the status a phone reads, and in no other', async () => {
    const s = await stand();
    expect((await s.call('status', {})).result).toMatchObject({ phoneKeys: true });
    expect(await s.handlers.get('status')?.({})).not.toHaveProperty('value.phoneKeys');
  });
});

describe('a card as a registered phone reads it', () => {
  it('is whole, its command as it stands, with no answer that lasts and one number for the card', async () => {
    const { s, p } = await registered(), { id } = s.raise(), got = await s.whole(p, id);
    expect(got).toMatchObject({ options: ['allow', 'deny'], kind: 'permission' });
    for (const part of [COMMAND, 'with no sandbox', s.front.folder, 'shell on this machine', 'w1: run: git push']) expect(got.text).toContain(part);
    expect([(await s.whole(p, id)).n, (await s.whole(p, s.raise().id)).n === got.n]).toEqual([got.n, false]);
  });

  // The plain line leads with its risk word; the command comes whole before the CLI's words, and the reach after them, so
  // no description stands before what runs. A card without a plain line reads as before.
  it('leads with the plain line, then the command, the CLI’s words and the reach', async () => {
    const { s, p } = await registered();
    const cardWords = { plain: 'Send commits to origin', said: { by: 'Kestrel CLI', text: 'Publish the branch' } };
    const lines = (await s.whole(p, s.raise({ ...PUSH, cardWords }).id)).text.split('\n');
    expect(lines.slice(0, 2)).toEqual(['Runs as you, with no sandbox', 'Send commits to origin · irreversible']);
    // The command keeps its own line breaks, so it takes as many lines as it has.
    const command = `command: ${COMMAND}`.split('\n');
    expect(lines.slice(-command.length - 2)).toEqual([...command, 'Kestrel CLI says: “Publish the branch”', 'Reaches: shell on this machine']);
    expect((await s.whole(p, s.raise().id)).text.split('\n').slice(0, 2)).toEqual(['Runs as you, with no sandbox', expect.stringMatching(/^In /u)]);
    // A plain line made for a call run as you says so itself: the card says it once.
    const asYou = { ...PUSH, detail: { ...PUSH.detail, reach: 'runs as you, outside the sandbox: shell in the worktree' }, cardWords: { plain: 'Send commits to origin, as you, with no sandbox' } };
    expect((await s.whole(p, s.raise(asYou).id)).text.split('\n').slice(0, 2)).toEqual(['Send commits to origin, as you, with no sandbox · irreversible', expect.not.stringContaining('with no sandbox')]);
    // A chat's own card keeps the sentence where its plain line does not say it, and says it once where the line does.
    const chat = async (plain: string): Promise<readonly string[]> => (await s.whole(p, s.raise({ here: true, kind: 'question', whole: () => undefined, cardWords: { plain } }, ['allow', 'deny']).id)).text.split('\n').slice(0, 2);
    expect(await chat('Run a command')).toEqual(['Runs as you, with no sandbox', 'Run a command']);
    expect((await chat('Run a command, as you, with no sandbox')).filter((line) => line.includes('with no sandbox'))).toEqual(['Run a command, as you, with no sandbox']);
  });

  it('shows every character of the call, and of the phone’s name', async () => {
    const { s, p } = await registered(), command = 'ls \u202e\r\u2028\u200b\n\tnext\r';
    expect((await s.whole(p, s.raise({ ...PUSH, input: { command, cwd: '/w' } }).id)).text).toContain(`${String.raw`ls \u{202e}\u{d}\u{2028}\u{200b}`}\n\tnext${String.raw`\u{d}`}\ncwd: /w`);
    await s.offered(await phoneNamed('Tab\u202elet'));
    expect(s.up().at(-1)?.text).toContain(String.raw`Let the phone “Tab\u{202e}let”`);
  });

  it('shows every character of a choice, which is signed as shown and returned as it was given', async () => {
    const { s, p } = await registered(), { id, said } = s.raise({ here: true, kind: 'question', whole: () => undefined }, ['main', 'ma\u200bin']), w = await s.whole(p, id), shown = String.raw`ma\u{200b}in`;
    expect(w.options).toEqual(['main', shown]);
    await s.send(id, shown, await s.signed(p, id, w, shown));
    expect(await said).toBe('ma\u200bin');
  });

  it.each<[string, Asks, readonly string[]]>([
    ['a secret', { here: true, kind: 'question', secret: true, whole: () => undefined }, ['allow', 'deny']],
    ['a card that is not of the user’s own work', { kind: PUSH.kind, input: PUSH.input, detail: PUSH.detail }, ['allow', 'deny']],
    ['a plan', { here: true, kind: 'plan', whole: () => undefined }, ['yes', 'no']],
    ['one of Briefy’s own acts', { here: true, kind: 'question' }, ['keep', 'delete']],
    ['a card that takes words alone', { here: true, kind: 'question', whole: () => undefined }, []],
  ])('is not given for %s', async (_what, extra, options) => {
    const { s, p } = await registered();
    expect((await s.read(p, s.raise(extra, options).id)).error).toContain('own terminal window');
  });

  it('is given for a question of the chat, and not for a secret nor for a change to a file of the user’s own', async () => {
    const { s, p } = await registered(), ctx = toolCtx(s.front.folder);
    const asked = async (over: Partial<Parameters<typeof askPerson>[2]>): Promise<RelayAnswer> => {
      const before = s.up().length;
      void askPerson('Which branch?', ['main', 'next'], { ctx: { ...ctx, ask: (_text, options, extra) => s.raise({ ...extra, here: true }, options).said }, ...over });
      expect(s.up()).toHaveLength(before + 1);
      return s.read(p, s.up().at(-1)?.questionId ?? '');
    };
    expect((await asked({})).result).toMatchObject({ kind: 'question', options: ['main', 'next'] });
    for (const over of [{ secret: true }, { theirs: true }] as const) expect((await asked(over)).error).toContain('own terminal window');
  });

  it('is not given where it is too long to be whole, nor to a phone that is not registered', async () => {
    const s = await stand(), p = await phoneNamed('Pocket');
    expect((await s.read(p, s.raise().id)).error).toContain('not registered');
    await s.register(p);
    expect((await s.read(p, s.raise({ ...PUSH, input: { command: 'x'.repeat(700_000) } }).id)).error).toContain('too long');
  });
});

describe('a signed answer', () => {
  it('closes the card once and names the phone, and answers no other card', async () => {
    const { s, p } = await registered(), { id, said } = s.raise(), signed = await s.signed(p, id, await s.whole(p, id), 'allow');
    expect((await s.send(id, 'allow', signed)).error).toBeUndefined();
    expect(await said).toBe('allow');
    const next = s.raise();
    await s.whole(p, next.id);
    await s.send(id, 'allow', signed);
    expect(s.seen.filter((e) => e.type === 'question.answered' && e.questionId === id)).toEqual([expect.objectContaining({ answer: 'allow', phone: true, from: 'Pocket' })]);
    refused(s, next.id, await s.send(next.id, 'allow', signed));
  });

  it.each<[string, (s: Stand, p: Phone, o: { readonly id: string; readonly w: Whole }) => Promise<Signed>]>([
    ['by another key', async (s, p, { id, w }) => ({ ...await s.signed(await phoneNamed('Other'), id, w, 'allow'), keyId: p.keyId })],
    ['by a phone that is not registered', async (s, _p, { id, w }) => s.signed(await phoneNamed('Other'), id, w, 'allow')],
    ['for another answer', (s, p, { id, w }) => s.signed(p, id, w, 'deny')],
    ['for a changed text', (s, p, { id, w }) => s.signed(p, id, { ...w, text: `${w.text} ` }, 'allow')],
    ['with another card’s number', async (s, p, { id, w }) => s.signed(p, id, { ...w, n: (await s.whole(p, s.raise().id)).n }, 'allow')],
  ])('%s is refused, and the card stays', async (_what, sign) => {
    const { s, p } = await registered(), { id } = s.raise();
    refused(s, id, await s.send(id, 'allow', await sign(s, p, { id, w: await s.whole(p, id) })));
  });

  it('is refused where the phone was not offered it', async () => {
    const { s, p } = await registered(), { id } = s.raise();
    refused(s, id, await s.send(id, 'always', await s.signed(p, id, await s.whole(p, id), 'always')));
  });

  it('is refused from a phone that was removed', async () => {
    const { s, p } = await registered(), { id } = s.raise(), signed = await s.signed(p, id, await s.whole(p, id), 'allow');
    await s.keys.remove({ keyId: p.keyId }, undefined, () => Promise.resolve('here'));
    refused(s, id, await s.send(id, 'allow', signed));
  });

  it('is refused where the phone was removed, or registered again, while it was checked', async () => {
    const { s, p } = await registered(), { id } = s.raise(), signed = await s.signed(p, id, await s.whole(p, id), 'allow');
    const card = s.up().find((c) => c.questionId === id), answer = { questionId: id, answer: 'allow', signed };
    /** The phone as the store holds it before the check, and after it. */
    const signer = (after: readonly number[]): Promise<string | undefined> => {
      const held = [[EARLY], after].map((times) => JSON.stringify(s.kept().flatMap((phone) => times.map((at) => ({ ...phone, at })))));
      return signerOf({ doorOf: () => held.shift() ?? null }, answer, card);
    };
    expect([await signer([EARLY]), await signer([EARLY + 1]), await signer([])]).toEqual(['Pocket', undefined, undefined]);
  });

  it('takes any one of a question’s choices, and none beside them', async () => {
    const { s, p } = await registered(), { id, said } = s.raise({ here: true, kind: 'question', whole: () => undefined }, ['main', 'a new branch', 'allow', 'deny']), w = await s.whole(p, id);
    expect(w.options).toEqual(['main', 'a new branch', 'allow', 'deny']);
    refused(s, id, await s.send(id, 'another', await s.signed(p, id, w, 'another')));
    await s.send(id, 'a new branch', await s.signed(p, id, w, 'a new branch'));
    expect(await said).toBe('a new branch');
  });

  it('takes the list signed for a question that takes several, in its order, and nothing else', async () => {
    const { s, p } = await registered(), options = ['lint', 'types', 'unit, fast'], list = ['unit, fast', 'lint'], asks = { here: true, kind: 'question', whole: () => undefined } as const;
    const { id, said } = s.raise({ ...asks, several: true }, options), w = await s.whole(p, id), signed = await s.signed(p, id, w, list);
    expect(w).toMatchObject({ options, several: true });
    refused(s, id, await s.sendList(id, list.toReversed(), signed));
    refused(s, id, await s.sendList(id, ['lint', 'other'], await s.signed(p, id, w, ['lint', 'other'])));
    refused(s, id, await s.send(id, 'lint', await s.signed(p, id, w, 'lint')));
    expect((await s.sendList(id, list, signed)).error).toBeUndefined();
    expect([await said, s.seen.at(-1)]).toMatchObject(['unit, fast, lint', { type: 'question.answered', picked: list, from: 'Pocket' }]);
    // A list sent to a card that takes one answer closes nothing, whatever is signed.
    const one = s.raise(asks, options);
    expect((await s.sendList(one.id, ['lint'], await s.signed(p, one.id, await s.whole(p, one.id), ['lint']))).error).toBe(NOT_SEVERAL);
    expect(s.up().map((c) => c.questionId)).toEqual([one.id]);
  });

  it('is refused to a card raised before the phone was registered', async () => {
    const { s, p } = await registered(), { id } = s.raise(), signed = await s.signed(p, id, await s.whole(p, id), 'allow');
    s.at(LATER);
    await s.register(p);
    expect((await s.read(p, id)).error).toContain('before this phone was registered');
    refused(s, id, await s.send(id, 'allow', signed));
  });

  it('is needed: with no phone registered, or no signature, a phone’s answer is refused', async () => {
    const s = await stand(), first = s.raise();
    refused(s, first.id, await s.send(first.id, 'allow'));
    await s.register(await phoneNamed('Pocket'));
    const second = s.raise();
    refused(s, second.id, await s.send(second.id, 'allow'));
  });
});
