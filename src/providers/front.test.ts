import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { CliLogin } from './claude-status.js';
import { chooseFront, cliChoice, cliInstallation, listCandidates, rankCandidates, rowNamed, selectFront, startingFront } from './front.js';
import type { Candidate } from './index.js';
import { ANY_ONE, CHAT_WAYS, NO_CHAT, NO_INSTALLED_CHAT } from './logins.js';
import { KEYS, keysChanged, useKeyRing } from './keys.js';
import * as loginHomes from './login-homes.js';
import { faultIn } from '../core/fault.js';
import { err, ok } from '../core/result.js';
import { readConfig, writeConfig } from '../core/config.js';
import { tempDir } from '../workers/fixture.js';
import { join } from 'node:path';

afterEach(() => { vi.restoreAllMocks(); });

const c = (id: string): Candidate => ({ id, model: id.split(':')[1] ?? '', mark: '·', short: id.split(':')[1] ?? '', effort: 'none', cacheMinTokens: null, quota: 'plan', priced: false, open: () => { throw new Error('not opened'); }, sealed: null });

/** The live boundaries supplied by startup: candidate listing, durable setters and the existing session opener. */
const chatSelection = (answer = '') => {
  vi.spyOn(loginHomes, 'briefyCodexProfile').mockResolvedValue(err('stand-in native profile'));
  const legacy = { ...c('openai-api:gpt-5.6-luna'), quota: 'api' as const };
  const cli = c('acp:cursor');
  const state = { answer, cancelled: false, current: 'none:no-model', saved: undefined as string | undefined, rows: [cli], legacy: [legacy] as Candidate[], preferred: legacy.id, lent: null as string | null, planOff: false };
  const ask = vi.fn<(text: string, options: readonly string[]) => Promise<string>>().mockImplementation((_text, options) => Promise.resolve(options[0] ?? ''));
  const save = vi.fn((word: 'keep' | 'move') => { state.answer = word; return Promise.resolve(); });
  const ready = vi.fn(() => Promise.resolve());
  const apply = vi.fn((next: Candidate) => { state.current = next.id; return Promise.resolve(); });
  const keep = vi.fn((id: string) => { state.saved = id; return Promise.resolve(); });
  const selection = { available: () => state.rows, current: () => state.current, cancelled: () => state.cancelled, keep, apply };
  const make = (saveAnswer: (word: 'keep' | 'move') => Promise<void> = save) => cliChoice({
    ...selection, saved: () => state.saved, preferred: () => state.preferred, ready, ask,
    select: (id) => selectFront(selection, id),
    chat: { answer: () => state.answer, save: saveAnswer, legacy: () => state.legacy, planOff: () => state.planOff },
    lent: () => state.lent,
  });
  return { state, cli, legacy, ask, save, apply, keep, ready, selection, make, choice: make() };
};

describe('remembering keep or move', () => {
  // The answer was asked once and never again (2026-11-28): `/settings chat keep|move` saves the card's own word,
  // which is all `state.answer` stands for here, and the next line acts on it.
  it('follows the answer said again: keep, then move, then keep, each on the next line and with one question in all', async () => {
    const f = chatSelection('keep');
    expect([await f.choice(), f.state.current]).toEqual([ok(undefined), f.legacy.id]);
    f.state.answer = 'move';
    expect([await f.make()(), f.state.current, f.state.saved]).toEqual([ok(undefined), f.cli.id, f.cli.id]);
    f.state.answer = 'keep';
    expect([await f.make()(), f.state.current]).toEqual([ok(undefined), f.legacy.id]);
    f.state.answer = 'move';
    expect([await f.make()(), f.state.current]).toEqual([ok(undefined), f.cli.id]);
    // Only the first move asked which CLI; the keep-or-move card itself is never drawn for an answer already given.
    expect(f.ask).toHaveBeenCalledTimes(1);
    expect(f.save).not.toHaveBeenCalled();
  });

  it('writes no pick where `keep` was said while the card that asks which CLI stood, and calls a CLI on its default by its name', async () => {
    const f = chatSelection('move');
    f.ask.mockImplementationOnce((_text, options) => { f.state.answer = 'keep'; return Promise.resolve(options[0] ?? ''); });
    expect(await f.choice()).toEqual(err('Your chat choice changed while choosing; send your line again.'));
    expect([f.keep.mock.calls.length, f.state.saved, f.state.current]).toEqual([0, undefined, 'none:no-model']);
    // The line sent again acts on the word: the kept chat, and no question.
    expect([await f.make()(), f.state.current, f.ask.mock.calls.length]).toEqual([ok(undefined), f.legacy.id, 1]);
    const own = { ...f.cli, id: 'acp:own', model: 'default', short: 'Some CLI · installed CLI' };
    expect(await selectFront({ ...f.selection, available: () => [own] }, own.id)).toEqual(ok('Chat model is now Some CLI'));
  });

  it('says the word that leads out where an answer leads nowhere, and names it on the card', async () => {
    const gone = chatSelection('keep');
    gone.state.legacy = [];
    expect(await gone.choice()).toEqual(err('The chat you kept has no model signed in now — /key adds an API key; /settings chat move chats on an installed CLI'));
    expect(gone.apply).not.toHaveBeenCalled();
    // A plan login whose chat inside Briefy is switched off is a way too, as the no-model stand-in said here before.
    gone.state.planOff = true;
    expect(await gone.make()()).toEqual(err('The chat you kept has no model signed in now — /key adds an API key, or /settings plan-chat on chats on your plan inside Briefy; /settings chat move chats on an installed CLI'));
    const nowhere = chatSelection('move');
    nowhere.state.rows = [];
    const refused = await nowhere.choice();
    expect(!refused.ok && refused.error.split('\n').at(-1)).toBe('/settings chat keep goes back to your API or ChatGPT chat.');
    const asked = chatSelection();
    await asked.choice();
    expect(asked.ask.mock.calls[0]?.[0]).toContain('Briefy remembers this answer; /settings chat keep|move changes it.');
  });

  it.each(['keep', 'move'] as const)('durably saves %s once and restores it without another question', async (word) => {
    const path = join(await tempDir(), 'chat.json');
    const f = chatSelection();
    f.ask.mockResolvedValueOnce(word === 'keep' ? 'Keep today’s chat' : 'Move to an installed CLI').mockResolvedValue(f.cli.id);
    f.save.mockImplementation(async (answer) => {
      f.state.answer = answer;
      const written = await writeConfig(path, { keepChat: answer });
      if (!written.ok) throw new Error(written.error);
    });
    expect(await f.choice()).toEqual(ok(undefined));
    expect((await readConfig(path)).keepChat).toBe(word);
    expect(f.save).toHaveBeenCalledExactlyOnceWith(word);
    const expected = word === 'keep' ? f.legacy.id : f.cli.id;
    expect(f.state.current).toBe(expected);
    const questions = word === 'keep' ? 1 : 2;
    expect(f.ask).toHaveBeenCalledTimes(questions);
    f.state.answer = (await readConfig(path)).keepChat;
    f.state.current = 'none:no-model';
    expect(await f.make()()).toEqual(ok(undefined));
    expect(f.state.current).toBe(expected);
    expect(f.ask).toHaveBeenCalledTimes(questions);
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.ready).toHaveBeenCalledTimes(word === 'keep' ? 0 : 2);
  });

  it.each(['consent', 'selection'] as const)('shares the pending %s save despite its in-memory patch', async (stage) => {
    const f = chatSelection(stage === 'consent' ? '' : 'move');
    const disk = Promise.withResolvers<undefined>();
    if (stage === 'consent') {
      f.ask.mockResolvedValueOnce('Move to an installed CLI');
      f.save.mockImplementation((word) => { f.state.answer = word; return disk.promise; });
    } else {
      f.keep.mockImplementation((id) => { f.state.saved = id; return disk.promise; });
    }
    f.ask.mockResolvedValue(f.cli.id);
    const first = f.choice();
    await vi.waitFor(() => { expect(stage === 'consent' ? f.save : f.keep).toHaveBeenCalledTimes(1); });
    const concurrent = f.choice();
    expect(f.apply).not.toHaveBeenCalled();
    disk.resolve(undefined);
    expect(await Promise.all([first, concurrent])).toEqual([ok(undefined), ok(undefined)]);
    expect(f.keep).toHaveBeenCalledExactlyOnceWith(f.cli.id);
    expect(f.ask).toHaveBeenCalledTimes(stage === 'consent' ? 2 : 1);
    expect(f.apply.mock.calls.map(([next]) => next.id)).toEqual([f.cli.id]);
  });

  it.each(['keep', 'move'] as const)('asks %s again after a failed disk write, and a later write that lands decides', async (word) => {
    const f = chatSelection();
    const label = word === 'keep' ? 'Keep today’s chat' : 'Move to an installed CLI';
    f.ask.mockResolvedValueOnce(label).mockResolvedValueOnce(label).mockResolvedValue(f.cli.id);
    // liveConfig publishes an answer only once it is on disk: the failed write leaves the answer unasked.
    f.save.mockRejectedValueOnce(new Error('disk full')).mockImplementation((answer) => { f.state.answer = answer; return Promise.resolve(); });
    expect(await f.choice()).toEqual(err('could not remember your chat choice: disk full'));
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.keep).not.toHaveBeenCalled();
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.save.mock.calls).toEqual([[word], [word]]);
  });

  it('takes a row by the name it is shown by, saves its id and says what pays for it', async () => {
    const f = chatSelection('move');
    const local = { ...c('ollama:qwen3:8b'), model: 'qwen3:8b', short: 'qwen3:8b', quota: 'local' as const };
    const plan = { ...c('claude-session:claude-opus-5-6'), short: 'opus-5-6' };
    const own = { ...c('acp:own'), model: 'default', short: 'Own · installed CLI' };
    const key = { ...c('openai-api:gpt-5-nano'), quota: 'api' as const };
    f.state.rows = [own, plan, local, key];
    const picks = [['qwen3:8b', local.id, 'qwen3:8b · paid by this machine'], ['opus-5-6', plan.id, 'claude-opus-5-6 · paid by your '], ['claude-opus-5-6', plan.id, ''], ['Own', own.id, 'Own · paid by your plan'], ['gpt-5-nano', key.id, 'gpt-5-nano · paid by your API key'], [key.id, key.id, 'gpt-5-nano · paid by your API key']] as const;
    for (const [word, id, said] of picks) {
      f.state.current = 'none:no-model';
      expect(await selectFront(f.selection, word), word).toEqual(ok(expect.stringContaining(`Chat model is now ${said}`)));
      expect([f.state.saved, f.state.current], word).toEqual([id, id]);
    }
    f.keep.mockClear();
    // Neither a part of a name, nor its other case, nor the inner word of a CLI on its own default is a name.
    for (const word of ['qwen3', 'QWEN3:8b', 'default', '']) expect(await selectFront(f.selection, word), word).toEqual(err(`No chat model named ${word}`));
    expect(f.keep).not.toHaveBeenCalled();
  });

  it('says what pays for a pick by the sign-in of the CLI it runs on, where one was read', async () => {
    const own = { ...c('acp:own'), model: 'default', short: 'Own · installed CLI' };
    const said = async (login?: CliLogin): Promise<unknown> => {
      const f = chatSelection('move');
      f.state.rows = [own];
      f.state.current = 'none:no-model';
      return selectFront({ ...f.selection, logins: () => (login === undefined ? {} : { 'acp:own': login }) }, 'Own');
    };
    const signedIn = (billing: CliLogin['billing']): CliLogin => ({ signedIn: true, billing, plan: null });
    const paid = await Promise.all([said(signedIn('api')), said(signedIn('plan')), said(signedIn(null)), said()]);
    expect(paid).toEqual(['your API key', 'your plan', 'billing not reported', 'your plan'].map((p) => ok(expect.stringContaining(`Chat model is now Own · paid by ${p}`))));
  });

  it('chooses none of several rows of one name: it answers with their ids, and an id still picks', async () => {
    const f = chatSelection('move');
    const plan = { ...c('codex-thread:gpt-5.6-luna') };
    f.state.rows = [plan, f.legacy];
    expect(await selectFront(f.selection, 'gpt-5.6-luna')).toEqual(err('2 models are called gpt-5.6-luna: codex-thread:gpt-5.6-luna (your ChatGPT plan), openai-api:gpt-5.6-luna (your API key) · /use <id> picks one'));
    expect([f.keep.mock.calls.length, f.apply.mock.calls.length]).toEqual([0, 0]);
    expect(await selectFront(f.selection, plan.id)).toEqual(ok('Chat model is now gpt-5.6-luna'));
    // A name that is another row's id is that row.
    f.state.rows = [{ ...f.legacy, short: plan.id }, plan];
    await selectFront(f.selection, plan.id);
    expect(f.state.saved).toBe(plan.id);
  });

  it.each([false, true])('waits for a concurrent /use without trusting its unsaved role (failure: %s)', async (failure) => {
    const f = chatSelection('move');
    f.state.rows = [{ ...f.cli, short: 'Cursor' }];
    const disk = Promise.withResolvers<undefined>();
    f.keep.mockImplementation((id) => { f.state.saved = id; return disk.promise; });
    // Picked by its shown name: the turn waits on the same row's id.
    const explicit = selectFront(f.selection, 'Cursor');
    const turn = f.choice();
    await vi.waitFor(() => { expect(f.ready).toHaveBeenCalledTimes(1); });
    expect(f.apply).not.toHaveBeenCalled();
    if (failure) disk.reject(new Error('read only'));
    else disk.resolve(undefined);
    const result = await explicit;
    expect(result.ok).toBe(!failure);
    const expected = failure ? err('could not remember this repo’s chat choice: read only') : ok(undefined);
    expect(await turn).toEqual(expected);
    expect(await selectFront(f.selection, 'unavailable:choice')).toEqual(err('No chat model named unavailable:choice'));
    expect(await f.choice()).toEqual(expected);
    expect(f.keep).toHaveBeenCalledTimes(1);
    expect(f.apply.mock.calls.map(([next]) => next.id)).toEqual(failure ? [] : [f.cli.id]);
    expect(f.ask).not.toHaveBeenCalled();
  });

  it.each(['keep', 'move'].flatMap((word) => [
    { word, mode: 'saved', firstResult: ok(undefined), secondResult: ok(undefined) },
    { word, mode: 'failed', firstResult: err('could not remember your chat choice: no space'), secondResult: err('could not remember your chat choice: no space') },
    { word, mode: 'cancelled', firstResult: ok(undefined), secondResult: err('Chat choice cancelled') },
    { word, mode: 'owner-cancelled', firstResult: err('Chat choice cancelled'), secondResult: ok(undefined) },
  ]))('shares global consent across repos and preserves each caller ($word, $mode)', async ({ word, mode, firstResult, secondResult }) => {
    const a = chatSelection(), b = chatSelection();
    a.ask.mockResolvedValueOnce(word === 'keep' ? 'Keep today’s chat' : 'Move to an installed CLI').mockResolvedValue(a.cli.id);
    const disk = Promise.withResolvers<undefined>();
    // liveConfig publishes an answer only once it is on disk, so a failed write leaves both repos unasked.
    const save = vi.fn((word: 'keep' | 'move') => disk.promise.then(() => {
      a.state.answer = word;
      b.state.answer = word;
    }));
    const first = a.make(save)();
    await vi.waitFor(() => { expect(save).toHaveBeenCalledExactlyOnceWith(word); });
    const other = b.make(save);
    const second = other();
    expect(a.apply.mock.calls.length + b.apply.mock.calls.length).toBe(0);
    b.state.cancelled = mode === 'cancelled';
    a.state.cancelled = mode === 'owner-cancelled';
    if (mode === 'failed') disk.reject(new Error('no space'));
    else disk.resolve(undefined);
    expect(await first).toEqual(firstResult);
    expect(await second).toEqual(secondResult);
    expect(await other()).toEqual(secondResult);
    const expectedId = word === 'keep' ? a.legacy.id : a.cli.id;
    expect(a.ask).toHaveBeenCalledTimes(1 + Number(word === 'move' && firstResult.ok));
    // After a failed write the next turn asks again and retries, here onto the same full disk.
    expect(b.ask).toHaveBeenCalledTimes(Number(word === 'move' && secondResult.ok) + Number(mode === 'failed'));
    expect(a.apply.mock.calls.map(([next]) => next.id)).toEqual(firstResult.ok ? [expectedId] : []);
    expect(b.apply.mock.calls.map(([next]) => next.id)).toEqual(secondResult.ok ? [expectedId] : []);
    expect(save).toHaveBeenCalledTimes(mode === 'failed' ? 2 : 1);
  });

  it('preserves a cancel during consent persistence without opening a front', async () => {
    const f = chatSelection();
    const disk = Promise.withResolvers<undefined>();
    f.ask.mockResolvedValue('Move to an installed CLI');
    f.save.mockImplementation((answer) => { f.state.answer = answer; return disk.promise; });
    const waiting = f.choice();
    await vi.waitFor(() => { expect(f.save).toHaveBeenCalledTimes(1); });
    f.state.cancelled = true;
    disk.resolve(undefined);
    expect(await waiting).toEqual(err('Chat choice cancelled'));
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.keep).not.toHaveBeenCalled();
    f.state.cancelled = false;
    f.ask.mockResolvedValue(f.cli.id);
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.state.current).toBe(f.cli.id);
  });

  it('treats an unanswered consent as cancellation and asks again without saving it', async () => {
    const f = chatSelection();
    f.ask.mockResolvedValueOnce('withdrawn').mockResolvedValue('Keep today’s chat');
    expect(await f.choice()).toEqual(err('Chat choice cancelled'));
    expect(f.save).not.toHaveBeenCalled();
    expect(f.apply).not.toHaveBeenCalled();
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.save).toHaveBeenCalledExactlyOnceWith('keep');
    expect(f.state.current).toBe(f.legacy.id);
  });

  it.each(['codex-thread:gpt-5.6-luna', 'ollama:local'])('offers keep only for an eligible legacy chat (%s)', async (id) => {
    const f = chatSelection();
    f.state.legacy = [c(id)];
    f.state.preferred = id;
    f.ask.mockImplementation((_text, options) => Promise.resolve(options[0] ?? ''));
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.ask).toHaveBeenCalledTimes(1);
    expect(f.state.current).toBe(id.startsWith('codex-thread:') ? id : f.cli.id);
    expect(f.save.mock.calls.map(([word]) => word)).toEqual(id.startsWith('codex-thread:') ? ['keep'] : []);
  });

  it('keeps a chosen CLI exact when it disappears and offers no replacement question', async () => {
    const f = chatSelection('move');
    f.state.saved = f.cli.id;
    f.state.rows = [c('claude-binary:cli')];
    expect(await f.choice()).toEqual(err(`${f.cli.id} is unavailable; your repo’s choice is unchanged. Choose another installed CLI with /use.`));
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.state.saved).toBe(f.cli.id);
    f.state.rows.push(f.cli);
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.state.current).toBe(f.cli.id);
  });

  // 2026-11-27: a key's models stand beside the installed CLIs (`index.ts candidates`), so a chat on one is kept by
  // being there. The fixture's `legacy` row is one such: a model on your OpenAI key.
  describe('a key’s rows beside the installed CLIs', () => {
    const [CLAUDE] = KEYS;
    if (CLAUDE === undefined) throw new Error('no key spec');
    const ON_KEY = `${CLAUDE.family}:claude-opus-5-5`;
    const shell = process.env[CLAUDE.env];
    /** The Claude key as the ring holds it: kept or not, switched off or on — never the shell's own. */
    const ringed = (o: { readonly kept: boolean; readonly off: boolean }): void => {
      process.env[CLAUDE.env] = '';
      useKeyRing({ sealed: (door) => (o.kept && door === CLAUDE.door ? 'sk-ant-api03-fixture-only-0123456789' : null), off: () => o.off, plan: () => false });
      keysChanged();
    };
    afterEach(() => {
      useKeyRing(null);
      if (shell === undefined) Reflect.deleteProperty(process.env, CLAUDE.env);
      else process.env[CLAUDE.env] = shell;
    });

    // Your key runs only what you put on it: a new folder asks, the chat you chose before offered first, never started unasked.
    const IN_MODEL = 'Your other models are in /model.';
    const BILLS = 'A model on your API key bills that key.';
    it.each([
      { said: 'asks in a new folder, the chat you chose before first, and keeps the answer as this repo’s choice', answer: '', clis: true, lent: false, on: 'key', card: [IN_MODEL, BILLS], offered: ['key', 'cli'] },
      { said: 'asks which CLI after “move”, of the CLIs alone, and says where the key’s models are', answer: 'move', clis: true, lent: false, on: 'cli', card: [IN_MODEL], offered: ['cli'] },
      { said: 'asks which CLI where that model was only lent to the chat: a loan is no choice to write down', answer: '', clis: true, lent: true, on: 'cli', card: [IN_MODEL], offered: ['cli'] },
      { said: 'asks which of the key’s models where no installed CLI can chat here, and says it bills the key', answer: 'move', clis: false, lent: false, on: 'key', card: [BILLS], offered: ['key'] },
    ])('$said', async ({ answer, clis, lent, on, card, offered }) => {
      const f = chatSelection(answer);
      f.state.rows = clis ? [f.cli, f.legacy] : [f.legacy];
      f.state.lent = lent ? f.legacy.id : null;
      const chosen = on === 'key' ? f.legacy : f.cli;
      expect([await f.choice(), f.state.saved, f.state.current, f.save.mock.calls.length]).toEqual([ok(undefined), chosen.id, chosen.id, 0]);
      // The one card there is: its options the rows asked of, and what it says of the key.
      const row = (k: string): string => (k === 'key' ? f.legacy : f.cli).short;
      expect(f.ask.mock.calls.map(([text, options]) => [[IN_MODEL, BILLS].filter((words) => text.includes(words)), options])).toEqual([[card, offered.map(row)]]);
    });

    it('names a row by its id on the card where another row shares its short name', async () => {
      const f = chatSelection();
      const twin = { ...f.legacy, short: f.cli.short };
      f.state.rows = [f.cli, twin];
      f.state.legacy = [twin];
      f.state.preferred = twin.id;
      f.ask.mockImplementation((_text, options) => Promise.resolve(options[1] ?? ''));
      expect([await f.choice(), f.state.saved, f.ask.mock.calls.map(([, options]) => options)]).toEqual([ok(undefined), f.cli.id, [[twin.id, f.cli.id]]]);
    });

    // A local model and a model server you added stand in the same list: asked of like a key's, with no word of a bill.
    // The chat you chose before is offered first in a new folder, and named on the card.
    it('asks which of your own models where a local one is all that can chat, and offers one you chose before first', async () => {
      const local: Candidate = { ...c('ollama:local'), quota: 'local' };
      const asked = chatSelection('move');
      asked.state.rows = [local];
      expect(await asked.choice()).toEqual(ok(undefined));
      expect(asked.ask.mock.calls.map(([text, options]) => [text.includes('Which model should provide chat for this repo?'), text.includes(BILLS), options])).toEqual([[true, false, [local.short]]]);
      const kept = chatSelection();
      kept.state.rows = [kept.cli, local];
      kept.state.legacy = [local];
      kept.state.preferred = local.id;
      expect([await kept.choice(), kept.state.saved, kept.ask.mock.calls.map(([text, options]) => [text.includes(`${local.short} is the one you chose before.`), options])]).toEqual([ok(undefined), local.id, [[true, [local.short, kept.cli.short]]]]);
    });

    // `/key off` says "every role on it is back on your plan": the chat too, on that vendor's installed CLI, and the
    // repo's choice still names the key's row, so `/key on` brings it back.
    it('goes to that vendor’s installed CLI while the key is off, on the same model, and comes back when it is on', async () => {
      const f = chatSelection('move');
      const [own, same] = [c('claude-binary:cli'), c('claude-binary:claude-opus-5-5')];
      f.state.saved = ON_KEY;
      f.state.rows = [f.cli, own, same];
      ringed({ kept: true, off: true });
      expect(await f.choice()).toEqual(ok(undefined));
      expect([f.state.current, f.state.saved]).toEqual([same.id, ON_KEY]);
      // Where the move left it, it stays: a model that CLI's sign-in stops listing reopens nothing, turn after turn.
      f.state.rows = [f.cli, own];
      expect([await f.choice(), await f.choice()]).toEqual([ok(undefined), ok(undefined)]);
      expect([f.state.current, f.apply.mock.calls.length]).toEqual([same.id, 1]);
      ringed({ kept: true, off: false });
      f.state.rows = [f.cli, own, { ...c(ON_KEY), quota: 'api' as const }];
      expect(await f.choice()).toEqual(ok(undefined));
      expect([f.state.current, f.state.saved]).toEqual([ON_KEY, ON_KEY]);
      expect(f.ask).not.toHaveBeenCalled();
    });

    it.each([
      { kept: true, off: true, why: `your ${CLAUDE.name} is off — /key claude on brings it back` },
      { kept: false, off: false, why: `your ${CLAUDE.name} is not kept here — /key claude opens a hidden box for one` },
      { kept: true, off: false, why: `your ${CLAUDE.name} does not list that model now` },
    ])('says why, and the way back, where no such CLI is here: $why', async ({ kept, off, why }) => {
      const f = chatSelection('move');
      f.state.saved = ON_KEY;
      ringed({ kept, off });
      expect(await f.choice()).toEqual(err(`${ON_KEY} is unavailable: ${why}. Your repo’s choice is unchanged; /use picks another.`));
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.state.saved).toBe(ON_KEY);
    });

    // Only your word moves it: a key that is on (the model gone from its list), or simply not here — never kept, or your
    // shell's variable absent this time — moves the chat onto no other login, with that vendor's CLI installed too.
    it.each([{ kept: true }, { kept: false }])('moves onto no other login where the key was not switched off (kept: $kept)', async ({ kept }) => {
      const f = chatSelection('move');
      f.state.saved = ON_KEY;
      f.state.rows = [c('claude-binary:cli'), c('claude-binary:claude-opus-5-5')];
      ringed({ kept, off: false });
      expect((await f.choice()).ok).toBe(false);
      expect([f.apply.mock.calls.length, f.state.saved]).toEqual([0, ON_KEY]);
    });
  });

  // A plan login changes nothing here: its installed CLI is a row of its own wherever it is found.
  it('says one model is needed, then each way to one on its own line, a CLI’s own cause, and the CLIs that are not here by name', async () => {
    const f = chatSelection('move');
    f.state.rows = [];
    const answered = await f.choice();
    const said = answered.ok ? '' : answered.error;
    expect(said.split(NO_INSTALLED_CHAT).length - 1).toBe(1);
    const lines = said.split('\n');
    expect(lines.slice(1, 1 + CHAT_WAYS.length)).toEqual(CHAT_WAYS);
    // Beside a CLI that is not here stands no failure; one that is not ready keeps its cause.
    expect(said).not.toContain('unavailable');
    expect(lines).toContain('Codex · own login: stand-in native profile');
    expect(lines).toContain('More CLIs that chat here once installed: Cursor, Copilot');
    expect(lines.find((line) => line.startsWith('Open in a tab with /drive, no chat yet: '))).toContain('Kilo Code');
    // The card says the same: a short title, every line under it, none of it folded.
    expect(faultIn(answered)).toMatchObject({ what: NO_CHAT, why: [ANY_ONE, ...lines.slice(1)].join('\n'), whole: true });
    expect(f.ask).not.toHaveBeenCalled();
  });

  it('names a key of yours that is switched off, and what switches it on, where none can chat', async () => {
    onTestFinished(() => { useKeyRing(null); keysChanged(); });
    useKeyRing({ sealed: () => 'sk-ant-api03-fixture-only-0123456789', off: (vendor) => vendor === 'anthropic', plan: () => false });
    keysChanged();
    const f = chatSelection('move');
    f.state.rows = [];
    const answered = await f.choice();
    expect((answered.ok ? '' : answered.error).split('\n').filter((line) => line.includes('switched off'))).toEqual(['· your Claude API key is switched off: `/key on`']);
  });

  // A fresh install: one sign-in, the Claude Code CLI, and nothing saved. Its first typed line chooses that CLI's own
  // row and chats on it; no switch stands between.
  it('chats on the installed Claude Code CLI from the first line on a machine with that CLI alone', async () => {
    const f = chatSelection('move');
    f.state.rows = [c('claude-binary:cli')];
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.ask).toHaveBeenCalledOnce();
    expect(f.state.saved).toBe('claude-binary:cli');
    expect(f.state.current).toBe('claude-binary:cli');
  });

  it('lists the installed Claude Code CLI as available on the card that asks which CLI chats', async () => {
    const f = chatSelection('move');
    f.state.rows = [f.cli, c('claude-binary:cli')];
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.ask.mock.calls[0]?.[0]).toContain('Claude Code — available: installed CLI · your plan');
    expect(f.ask.mock.calls[0]?.[0]).not.toContain('plan chat is off');
  });

  it('asks again over an unknown saved answer, then keeps the legacy chat without asking', async () => {
    const f = chatSelection('future-word');
    f.ask.mockResolvedValueOnce('Keep today’s chat');
    // The unknown word is asked again once and the new answer saved; then the turns start from nothing.
    expect([await f.choice(), f.ask.mock.calls.length, f.save.mock.calls]).toEqual([ok(undefined), 1, [['keep']]]);
    f.ask.mockClear();
    f.save.mockClear();
    f.apply.mockClear();
    f.state.current = 'none:no-model';
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.state.current).toBe(f.legacy.id);
    expect(await f.choice()).toEqual(ok(undefined));
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(f.ask).not.toHaveBeenCalled();
    expect(f.save).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'unavailable'] as const)('rechecks %s after persisting an exact picker selection', async (change) => {
    const f = chatSelection('move');
    f.keep.mockImplementation((id) => {
      f.state.saved = id;
      if (change === 'cancel') f.state.cancelled = true;
      if (change === 'unavailable') f.state.rows = [];
      return Promise.resolve();
    });
    const selected = await selectFront(f.selection, f.cli.id);
    expect(selected).toEqual(err(change === 'cancel' ? 'Chat choice cancelled' : `${f.cli.id} is unavailable; your repo’s choice is unchanged. Choose another installed CLI with /use.`));
    expect(f.keep).toHaveBeenCalledExactlyOnceWith(f.cli.id);
    expect(f.apply).not.toHaveBeenCalled();
  });
});

it.each(['codex', 'claude'])('shares asynchronous %s discovery, retries a missing installation and reuses a found CLI without more lookups', async (name) => {
  const lookup = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('lookup failed')).mockResolvedValue(`/installed/${name}`);
  try {
    const cli = cliInstallation(name, lookup);
    await cli.ready({ enabled: false });
    expect(lookup).not.toHaveBeenCalled();
    await Promise.all([cli.ready(), cli.ready()]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(cli.binary()).toBeNull();
    await expect(cli.ready()).rejects.toThrow('lookup failed');
    expect(cli.binary()).toBeNull();
    await cli.ready();
    expect(cli.binary()).toBe(`/installed/${name}`);
    await cli.ready();
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(lookup).toHaveBeenLastCalledWith(name);
  } finally { lookup.mockRestore(); }
});

it('shares a pending choice, releases a rejected question, and remembers a later explicit choice', async () => {
  vi.spyOn(loginHomes, 'briefyCodexProfile').mockResolvedValue(err('stand-in native profile'));
  const candidate = c('codex-native-thread:cli');
  let saved: string | undefined;
  let current = 'none:no-model';
  let cancel: (error: Error) => void = () => { throw new Error('no pending choice'); };
  const ask = vi.fn<() => Promise<string>>()
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { cancel = reject; }))
    .mockResolvedValue(candidate.id);
  const select = vi.fn((id: string) => {
    saved = id;
    current = id;
    return Promise.resolve(ok(id));
  });
  const choice = cliChoice({
    available: () => [candidate], current: () => current, saved: () => saved,
    preferred: () => null, ready: () => Promise.resolve(), ask, select,
    keep: () => Promise.resolve(), apply: () => Promise.resolve(),
  });
  const first = choice();
  const concurrent = choice();
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledTimes(1); });
  cancel(new Error('cancelled'));
  expect(await first).toEqual({ ok: false, error: 'cancelled' });
  expect(await concurrent).toEqual({ ok: false, error: 'cancelled' });
  expect(select).not.toHaveBeenCalled();
  expect(await choice()).toEqual(ok(undefined));
  expect(await choice()).toEqual(ok(undefined));
  expect(ask).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledExactlyOnceWith(candidate.id);
});

it('records who selected a chat model: the user, or Briefy', async () => {
  const f = chatSelection();
  await selectFront(f.selection, f.cli.id);
  f.state.current = 'none:no-model';
  await selectFront(f.selection, f.cli.id, { unasked: true });
  expect(f.apply.mock.calls).toEqual([[f.cli, 'chosen by the user'], [f.cli, 'kept by Briefy, already signed in']]);
  expect(startingFront([], null)?.reason).toBe('no chat model is chosen yet');
  expect(startingFront([], f.cli.id)?.reason).toBe('the chosen chat model is not available now');
});

describe('rowNamed — a name typed for a role that spawns', () => {
  const row = (id: string, short: string, quota: Candidate['quota'] = 'plan'): Candidate => ({ ...c(id), model: id.endsWith(':cli') ? 'default' : id.slice(id.lastIndexOf(':') + 1), short, quota });
  const rows = [
    row('claude-binary:cli', 'Claude Code · installed CLI'), row('codex-native-thread:cli', 'Codex · installed CLI'), row('claude-binary:claude-opus-5-6', 'opus-5-6'),
    row('claude-binary:claude-haiku-5-5', 'haiku-5-5'), row('anthropic-api:claude-haiku-5-5', 'haiku-5-5', 'api'), row('acp:cursor:m-1', 'm-1'), row('codex-thread:m-1', 'm-1'), row('ollama:codex', 'codex', 'local'),
  ];
  const named = (word: string): ReturnType<typeof rowNamed> => rowNamed(rows, word, '/role worker <id>');

  it('is the id of the one row of that name, also where that row runs no worker: the role refuses it by its id', () => {
    expect(['opus-5-6', 'claude-opus-5-6', 'Claude Code', 'Codex', 'claude-binary:cli'].map((word) => named(word))).toEqual(
      ['claude-binary:claude-opus-5-6', 'claude-binary:claude-opus-5-6', 'claude-binary:cli', 'codex-native-thread:cli', 'claude-binary:cli'].map((id) => ok(id)));
  });

  it('leaves an adapter, its identity and a word no row carries as typed, and lists the ids of a shared name', () => {
    for (const word of ['', 'codex', 'codex:m-1', 'turbo', 'OPUS-5-6']) expect(named(word), word).toEqual(ok(word));
    expect(named('haiku-5-5')).toEqual(err('2 models are called haiku-5-5: claude-binary:claude-haiku-5-5 (your plan), anthropic-api:claude-haiku-5-5 (your API key) · /role worker <id> picks one'));
  });

  it('says what pays for each row of a shared name by the sign-in of the CLI it runs on', () => {
    const by = (billing: CliLogin['billing']): ReturnType<typeof rowNamed> => rowNamed(rows, 'haiku-5-5', '/role worker <id>', { 'claude-binary:cli': { signedIn: true, billing, plan: null } });
    expect([by('api'), by('plan'), by(null)]).toEqual(['your API key', 'your plan', 'billing not reported'].map((p) => err(`2 models are called haiku-5-5: claude-binary:claude-haiku-5-5 (${p}), anthropic-api:claude-haiku-5-5 (your API key) · /role worker <id> picks one`)));
  });

  it('counts a row that runs no worker, so a key row beside it is never taken for the only one', () => {
    expect(named('m-1')).toEqual(err('2 models are called m-1: acp:cursor:m-1 (your plan, chat only), codex-thread:m-1 (your ChatGPT plan) · /role worker <id> picks one'));
    for (const id of ['acp:cursor:m-2', 'openai-compat:mine:m-2']) {
      const beside = [row(id, 'm-2'), row('openai-api:m-2', 'm-2', 'api')];
      expect(rowNamed(beside, 'm-2', '/pin 4 <id>'), id).toEqual(err(`2 models are called m-2: ${id} (your plan, chat only), openai-api:m-2 (your API key) · /pin 4 <id> picks one`));
    }
  });
});

describe('chooseFront', () => {
  const available = [c('codex-thread:gpt-5.6-luna'), c('claude-session:claude-sonnet-5'), c('openai-api:gpt-5.6-luna')];
  it('never switches an unavailable explicit native login to another login or billing path', () => {
    expect(chooseFront(available, 'codex-native-thread:gpt-x')).toBeNull();
    for (const id of ['codex-native-thread:cli', 'claude-binary:cli', 'acp:cursor', 'acp:copilot']) {
      expect(startingFront(available, id)?.candidate.id).toBe('none:no-model');
      expect(startingFront([...available, c(id)], id)?.candidate.id).toBe(id);
    }
    expect(startingFront(available, null)?.candidate.id).toBe('none:no-model');
    expect(startingFront(available, 'openai-api:gpt-5.6-luna', { keepChat: 'keep' })?.candidate.id).toBe('openai-api:gpt-5.6-luna');
  });
  it('takes the user choice when it is available, else Claude by default', () => {
    expect(chooseFront(available, 'openai-api:gpt-5.6-luna')?.candidate.id).toBe('openai-api:gpt-5.6-luna');
    expect(chooseFront(available, 'nope')?.candidate.id).toBe('claude-session:claude-sonnet-5');
    expect(chooseFront(available)?.reason).toContain('default');
    expect(chooseFront([])).toBeNull();
  });
  it('ranks the menu in preference order', () => {
    expect(rankCandidates(available).map((x) => x.id)).toEqual(['claude-session:claude-sonnet-5', 'openai-api:gpt-5.6-luna', 'codex-thread:gpt-5.6-luna']);
  });
});

describe('listCandidates — the picker (task row 58)', () => {
  it('keeps each family together in its own sign-in’s order, the families in preference order', () => {
    // As candidates() builds it: the plan's own order, then the codex login's — and a key's, listed first.
    const built = ['claude-session:claude-opus-5-5', 'claude-session:claude-sonnet-5', 'claude-session:claude-opus-5', 'claude-session:claude-opus-4-8', 'codex-thread:gpt-6.1-sol', 'codex-thread:gpt-5.6-luna', 'anthropic-api:claude-sonnet-5'].map(c);
    expect(listCandidates(built).map((x) => x.id)).toEqual(['anthropic-api:claude-sonnet-5', 'claude-session:claude-opus-5-5', 'claude-session:claude-sonnet-5', 'claude-session:claude-opus-5', 'claude-session:claude-opus-4-8', 'codex-thread:gpt-6.1-sol', 'codex-thread:gpt-5.6-luna']);
    // Ranked model by model, the model no preference takes — a third Opus — fell below the other family.
    expect(rankCandidates(built).map((x) => x.id).at(-1)).toBe('claude-session:claude-opus-4-8');
  });

  it('lists your installed CLIs together above a plan’s models, Claude Code first', () => {
    // As a welcome card can have it: Claude Code twelfth, under Cursor and Copilot.
    const built = ['codex-native-thread:cli', 'codex-native-thread:gpt-6.1-sol', 'codex-native-thread:gpt-5.5', 'acp:cursor', 'acp:copilot', 'claude-binary:cli', 'claude-binary:claude-opus-5-5'].map(c);
    expect(listCandidates(built).map((x) => x.id)).toEqual(['claude-binary:cli', 'codex-native-thread:cli', 'acp:cursor', 'acp:copilot', 'claude-binary:claude-opus-5-5', 'codex-native-thread:gpt-6.1-sol', 'codex-native-thread:gpt-5.5']);
  });
});

// Task row 63: a preference named a model, and stood for it alone until someone typed the next one in — the plan's
// default stayed on Sonnet 5 after its sign-in listed Sonnet 5.5.
describe('a preference stands for the newest of its line', () => {
  it('the default is the newest of the line its family offers, the day the sign-in lists it', () => {
    const listed = ['claude-session:claude-opus-5-5', 'claude-session:claude-fable-5-1', 'claude-session:claude-sonnet-5-5', 'claude-session:claude-haiku-4-5', 'claude-session:claude-sonnet-5'].map(c);
    // Task row 95: the strongest line first, the one the plan's own CLI runs — then the newest Sonnet.
    expect(chooseFront(listed)?.candidate.id).toBe('claude-session:claude-opus-5-5');
    expect(chooseFront(listed)?.reason).toContain('default without a key');
    expect(rankCandidates(listed).map((x) => x.id).slice(0, 2)).toEqual(['claude-session:claude-opus-5-5', 'claude-session:claude-sonnet-5-5']);
    // A key's family the same way: its newest Sonnet, whatever order the key lists them in.
    expect(chooseFront([c('anthropic-api:claude-sonnet-5'), c('anthropic-api:claude-sonnet-5-5')])?.candidate.id).toBe('anthropic-api:claude-sonnet-5-5');
    expect(chooseFront([c('anthropic-api:claude-sonnet-5-5'), c('anthropic-api:claude-opus-5-5')])?.candidate.id).toBe('anthropic-api:claude-opus-5-5');
  });

  it('two preferences of one line are its newest and its next newest; a line it does not offer takes nothing', () => {
    const listed = ['claude-session:claude-opus-4-8', 'claude-session:claude-opus-6', 'claude-session:claude-opus-5-5', 'codex-thread:gpt-6.1-sol'].map(c);
    expect(rankCandidates(listed).map((x) => x.id)).toEqual(['claude-session:claude-opus-6', 'claude-session:claude-opus-5-5', 'codex-thread:gpt-6.1-sol', 'claude-session:claude-opus-4-8']);
    expect(chooseFront(listed)?.candidate.id).toBe('claude-session:claude-opus-6');
  });

  it('a version is read whole: Sonnet 5.10 is newer than Sonnet 5.9', () => {
    expect(chooseFront([c('claude-session:claude-sonnet-5-9'), c('claude-session:claude-sonnet-5-10')])?.candidate.id).toBe('claude-session:claude-sonnet-5-10');
  });
});
