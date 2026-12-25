// What a worker is never given of the person's environment, known by its values: a secret by where it came from.
// Which variables hold a secret and which a setting is asked of the chat model by name alone, once per name, and kept;
// the person's word stands over its answer. Until either has answered, a value is a secret, but one too short or wordy
// to follow, which is a secret only once either says so.
import { lstat } from 'node:fs/promises';
import { delimiter, isAbsolute } from 'node:path';
import { z } from 'zod';
import { withAbort } from '../core/abort.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { followable, tooShort, useKeptOut, type Known } from '../core/secrets.js';
import type { EnvNameStore } from '../memory/store-env-names.js';
import { toolFreeDoor } from '../providers/answers.js';
import type { Candidate } from '../providers/index.js';
import { workerEnv } from './env.js';

/** A path, or a list of them, that is on disk: the name of a place a worker can look at, never what it holds. */
const placeOnDisk = async (value: string): Promise<boolean> => {
  const pieces = value.split(delimiter).filter((p) => p !== '');
  const there = await Promise.all(pieces.map(async (p) => isAbsolute(p) && (await tryCatch(() => lstat(p))).ok));
  return pieces.length > 0 && there.every(Boolean);
};

/** How a variable's value is named, never shown. */
const saidOf = (name: string): string => `the value of ${name}`;

/** **The values of `base` no worker is given**, by the variable that held them: a secret by where it came from, so
 *  whatever its format. Left out: one a worker is given anyway, inside a value it gets, a place on disk, and one too
 *  short or wordy to follow (`core/secrets.ts followable`). */
export const keptOutOf = async (base: NodeJS.ProcessEnv = process.env): Promise<readonly Known[]> => {
  const given = Object.values(workerEnv(base));
  const out = Object.entries(base).filter((e): e is [string, string] => typeof e[1] === 'string').filter(([, value]) => followable(value) && !given.some((g) => g.includes(value)));
  const places = await Promise.all(out.map(([, value]) => placeOnDisk(value)));
  return out.filter((_e, i) => places[i] !== true).map(([name, value]) => ({ said: saidOf(name), value, variable: name }));
};

/** The rest of `base` no worker is given, by variable: what is too short or wordy to follow until its variable is said
 *  to hold a secret. */
const unfollowedOf = async (base: NodeJS.ProcessEnv): Promise<readonly Known[]> => {
  const given = workerEnv(base);
  const out = Object.entries(base).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '' && !followable(e[1]) && given[e[0]] === undefined);
  const places = await Promise.all(out.map(([, value]) => placeOnDisk(value)));
  return out.filter((_e, i) => places[i] !== true).map(([name, value]) => ({ said: saidOf(name), value, variable: name, ...(tooShort(value) ? { readOnly: true } : {}) }));
};

/** Every value learnt, before any variable's answer is applied: those followed, and those too short or wordy to be. */
let learnt: readonly Known[] = [], unfollowed: readonly Known[] = [];
/** The chat model's answers, as the store keeps them, and the person's word (`config.envSecrets`). */
let judged = new Map<string, boolean>();
let yours: Readonly<Record<string, boolean>> = {};
/** Whether `k` counts as a secret: the person's word, else the model's answer, else `unanswered`. */
const heldAs = (k: Known, o: { readonly unanswered: boolean }): boolean => (k.variable === undefined ? o.unanswered : yours[k.variable] ?? judged.get(k.variable) ?? o.unanswered);
const publish = (): void => { useKeptOut([...learnt.filter((k) => heldAs(k, { unanswered: true })), ...unfollowed.filter((k) => heldAs(k, { unanswered: false }))]); };

/** What asking needs: where answers are kept, the person's word read now, and where the person is told what holds
 *  their work. */
export type Judge = {
  readonly store: Pick<EnvNameStore, 'envNamesJudged' | 'judgeEnvName'>;
  readonly yours: () => Promise<Readonly<Record<string, boolean>>>;
  readonly said: (line: string) => void;
};
/** One question put to the chat model outside its conversation, as the session puts any (`harness/front-session.ts
 *  asideFor`): metered, held while its plan's usage is spent, and in its turn on a local model. */
export type Ask = (prompt: string, maxOutputTokens: number, ms: number) => Promise<Result<string, string>>;
let judge: Judge | null = null;
type Chat = { readonly c: Candidate; readonly ask: Ask };
let chat: Chat | null = null;
/** Names being asked now, and names a model saw and left unanswered in this daemon's life, a model with no door to ask
 *  on included: asked again of the next model. A question that failed leaves its names to be asked again at the next
 *  chance. */
const flying = new Set<string>(), unanswered = new Set<string>();
/** Why no one has answered for a name, until the person is told: said where it holds work (`secretHeld`). */
const unsettled = new Map<string, string>();

/** How many names one question carries, and how long it may take. */
const NAMES_A_QUESTION = 50;
const ASK_MS = 120_000;
/** How long a call that reads a variable still being asked about waits for the answer: bounded, since on a local model
 *  the question waits for the very turn that made the call. */
const ANSWER_WAIT_MS = 15_000;
const ANSWER_TOKENS = 2_000;
const questionOf = (names: readonly string[]): string => `${[
  'You sort environment variable names. Answer with one JSON object and nothing else. Each name given is a key.',
  'Its value is true where the variable may hold a secret: a password, a token, an API key, a private key, a session',
  'cookie, a connection string with a password in it, or anything else that grants access. It is false where the',
  'variable holds a setting: a path, a plain URL, a host, an identifier, a mode, a preference. When unsure, true.',
].join(' ')}\n\nThe names: ${JSON.stringify(names)}`;

const ANSWER = z.record(z.string(), z.boolean());
/** The answers the reply gives for `names`, read from its JSON object; a name it does not answer is left unanswered. */
const answersIn = (reply: string, names: readonly string[]): ReadonlyMap<string, boolean> => {
  const json = attempt((): unknown => JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)));
  const read = json.ok ? ANSWER.safeParse(json.value) : null;
  const answers = new Map<string, boolean>();
  if (read?.success !== true) return answers;
  for (const name of names) {
    const secret = read.data[name];
    if (secret !== undefined) answers.set(name, secret);
  }
  return answers;
};

/** What to add to `config.json`, each name a secret: pasted unread it gives nothing away. Entries and never the whole
 *  `envSecrets`: a second one in the file would put out every word already in the first. */
export const wordFor = (names: readonly string[], config = paths.config): string => `${names.map((n) => `${JSON.stringify(n)}: true`).join(', ')} inside "envSecrets" in ${config} (add an "envSecrets": {} where there is none)`;

const settingsSaid = (names: readonly string[]): string =>
  `the chat model judged that ${names.join(', ')} ${names.length === 1 ? 'holds a setting, not a secret: its value is' : 'hold settings, not secrets: their values are'} no longer hidden, and no work is held for ${names.length === 1 ? 'it' : 'them'}. A worker in the sandbox is still not given ${names.length === 1 ? 'it' : 'them'}. To make ${names.length === 1 ? 'it a secret' : 'them secrets'} again, put ${wordFor(names)}`;

const heldSaid = (name: string, why: string): string =>
  `Work was held because ${name} may hold a secret, and ${why}. To settle it yourself, put ${wordFor([name])}, with true made false if it is only a setting. It is read each time briefy is opened.`;

const namesOf = (known: readonly Known[]): readonly string[] => [...new Set(known.flatMap((k) => k.variable ?? []))];

/** `names` left without an answer by the chat model now, and why. */
const leftOpen = (names: readonly string[], why: string): void => { names.forEach((n) => { unanswered.add(n); unsettled.set(n, why); }); };

/** One batch asked; why not, where the question failed. */
const askBatch = async (at: Chat, j: Judge, names: readonly string[]): Promise<string | null> => {
  const asked = await tryCatch(() => at.ask(questionOf(names), ANSWER_TOKENS, ASK_MS));
  const reply = asked.ok ? asked.value : err(asked.error.message);
  if (!reply.ok) return reply.error;
  const answers = answersIn(reply.value, names);
  for (const [name, secret] of answers) {
    const kept = j.store.judgeEnvName(name, secret);
    if (!kept.ok) log(`the answer for ${name} was not kept, so it is asked again at the next start: ${kept.error.message}`);
    judged.set(name, secret);
  }
  answers.forEach((_secret, n) => unsettled.delete(n));
  leftOpen(names.filter((n) => !answers.has(n)), `${at.c.id} gave no answer for it`);
  if (answers.size < names.length) log(`${at.c.id} answered ${String(answers.size)} of ${String(names.length)} environment variable names; the rest stay as they were`);
  publish();
  // Only what was held until now is logged: a value never followed changes nothing by being a setting.
  const followed = namesOf(learnt), settings = [...answers].filter(([name, secret]) => !secret && yours[name] === undefined && followed.includes(name)).map(([name]) => name);
  if (settings.length > 0) log(settingsSaid(settings));
  return null;
};

/** `names` put to the chat model, a batch at a time; why not, where a question failed. The first that fails, or
 *  throws, ends the round: the rest would fail alike. None is left as being asked. */
const askAll = (at: Chat, j: Judge, names: readonly string[]): Promise<string | null> => {
  const batches = Array.from({ length: Math.ceil(names.length / NAMES_A_QUESTION) }, (_v, i) => names.slice(i * NAMES_A_QUESTION, (i + 1) * NAMES_A_QUESTION));
  return batches.reduce<Promise<string | null>>((before, batch) => before.then((why) => why ?? askBatch(at, j, batch)), Promise.resolve(null)).catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause))).finally(() => { names.forEach((n) => flying.delete(n)); });
};

/** Every learnt name no one has answered, put to the chat model: those whose values are followed first, since work waits
 *  on them (`namesAnswered`), then the rest, which hold nothing until answered. */
const askNames = async (): Promise<void> => {
  const at = chat, j = judge;
  if (at === null || j === null) return;
  const open = (known: readonly Known[]): readonly string[] => namesOf(known).filter((n) => yours[n] === undefined && !judged.has(n) && !flying.has(n) && !unanswered.has(n));
  const names = open(learnt), rest = open(unfollowed).filter((n) => !names.includes(n)), door = toolFreeDoor(at.c);
  if (!door.ok) {
    leftOpen([...names, ...rest], `${at.c.id} is not asked which variables do (${door.error})`);
    if (names.length > 0) log(`${at.c.id} is not asked whether ${names.join(', ')} may hold secrets (${door.error}), so their values stay secrets`);
    return;
  }
  [...names, ...rest].forEach((n) => flying.add(n));
  const round = askAll(at, j, names);
  awaiting(names, round);
  const failed = await round;
  if (failed === null) {
    const why = await askAll(at, j, rest);
    if (why !== null) log(`${at.c.id} could not be asked about ${String(rest.length)} more environment variable names: ${why}`);
    return;
  }
  rest.forEach((n) => flying.delete(n));
  // Not `unanswered`: these are asked again at the next chance.
  names.filter((n) => !judged.has(n) && !unanswered.has(n)).forEach((n) => unsettled.set(n, `${at.c.id} could not be asked whether it does (${failed}); it is asked again the next time briefy is opened`));
  log(`environment variable names were not asked about to the end, so the values of those left stay secrets: ${failed}`);
};
const asking = (): void => { void askNames().catch((cause: unknown) => { log(`environment variable names were not asked about: ${cause instanceof Error ? cause.message : String(cause)}`); }); };

/** The names a call that reads one waits on now, and when the last of them is answered or has been waited for. */
const awaited = new Set<string>();
let answered: Promise<unknown> = Promise.resolve();
const awaiting = (names: readonly string[], round: Promise<unknown>): void => {
  if (names.length === 0) return;
  names.forEach((n) => awaited.add(n));
  let clock: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => { clock = setTimeout(resolve, ANSWER_WAIT_MS).unref(); });
  answered = Promise.all([answered, Promise.race([round, bound]).then(() => { clearTimeout(clock); names.forEach((n) => awaited.delete(n)); })]);
};
/** Whether `secret`, as a read of one is named (`floors.ts secretReadIn`), is a variable being asked about now, or its
 *  value, and may still be waited for. */
export const inQuestion = (secret: string): boolean => [...awaited].some((n) => secret === n || secret === saidOf(n));
/** **A read of `secret` held work**: where it is a variable no one has answered for, the person is told once why it
 *  counts as a secret and how to settle it. Until it holds something, that is the log's to say. */
export const secretHeld = (secret: string): void => {
  const open = [...unsettled].find(([n]) => (secret === n || secret === saidOf(n)) && yours[n] === undefined && !judged.has(n));
  if (open === undefined) return;
  unsettled.delete(open[0]);
  judge?.said(heldSaid(...open));
};
/** **Once the names being asked about now are answered**, have been waited for long enough, or `signal` ends the wait: a
 *  call that reads one is decided on the answer, not before it. Past the wait, a value not answered is a secret as before. */
export const namesAnswered = async (signal?: AbortSignal): Promise<void> => { await tryCatch(() => withAbort(answered, signal)); };

/** **Where answers are kept and asked**, from the daemon's store and config: the kept answers apply at once, and the
 *  names still unanswered are asked once there is a chat model. */
export const judgeEnvNames = async (j: Judge): Promise<void> => {
  judge = j;
  const kept = j.store.envNamesJudged();
  if (!kept.ok) log(`the kept answers on environment variable names could not be read, so every value stays a secret: ${kept.error.message}`);
  judged = new Map(kept.ok ? kept.value : []);
  yours = await j.yours();
  publish();
  asking();
};

/** **The chat model now** (`harness/front-session.ts readied`), and how a question is put to it: what the names are
 *  asked of. A new one asks again what the last one left unanswered. */
export const chatIs = (c: Candidate, ask: Ask): void => {
  if (chat?.c.id === c.id) return;
  chat = { c, ask };
  unanswered.clear();
  asking();
};

/** Learnt from the environment the daemon started in. */
export const learnKeptOut = async (base: NodeJS.ProcessEnv = process.env): Promise<void> => {
  [learnt, unfollowed] = await Promise.all([keptOutOf(base), unfollowedOf(base)]);
  publish();
};

/** Those of `next` that `known` does not hold, by variable and value. */
const newIn = (known: readonly Known[], next: readonly Known[]): readonly Known[] => {
  const keyOf = (k: Known): string => `${k.variable ?? ''}\0${k.value}`, seen = new Set(known.map(keyOf));
  return next.filter((k) => !seen.has(keyOf(k)));
};

/** **A shell's environment, handed over** (`env.shell`, sent by `start.ts connectHere`): what it keeps out of workers
 *  joins what the daemon's own start did, so a secret exported after the daemon started is followed too. Nothing is
 *  forgotten until the daemon stops. The person's word is read again, and new names are asked about. */
export const takeShellEnv = async (params: unknown): Promise<Result<number, string>> => {
  const given = z.record(z.string(), z.string()).safeParse(params);
  if (!given.success) return err('env.shell needs {VARIABLE: value}');
  const [shell, quiet, word] = await Promise.all([keptOutOf(given.data), unfollowedOf(given.data), judge?.yours()]);
  // Read after the wait, so two shells handed over at once both count.
  const added = newIn(learnt, shell);
  learnt = [...learnt, ...added];
  unfollowed = [...unfollowed, ...newIn(unfollowed, quiet)];
  if (word !== undefined) yours = word;
  publish();
  asking();
  return ok(added.length);
};
