// What a worker is never given of the person's environment, known by its values: a secret by where it came from.
// Which variables hold a secret and which a setting is asked of the chat model by name alone, once per name, and kept;
// the person's word stands over its answer. Until either has answered, a value is a secret.
import { lstat } from 'node:fs/promises';
import { delimiter, isAbsolute } from 'node:path';
import { z } from 'zod';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { followable, useKeptOut, type Known } from '../core/secrets.js';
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

/** **The values of `base` no worker is given**, by the variable that held them: a secret by where it came from, so
 *  whatever its format. Left out: one a worker is given anyway, inside a value it gets, a place on disk, and one too
 *  short or wordy to follow (`core/secrets.ts followable`). */
export const keptOutOf = async (base: NodeJS.ProcessEnv = process.env): Promise<readonly Known[]> => {
  const given = Object.values(workerEnv(base));
  const out = Object.entries(base).filter((e): e is [string, string] => typeof e[1] === 'string').filter(([, value]) => followable(value) && !given.some((g) => g.includes(value)));
  const places = await Promise.all(out.map(([, value]) => placeOnDisk(value)));
  return out.filter((_e, i) => places[i] !== true).map(([name, value]) => ({ said: `the value of ${name}`, value, variable: name }));
};

/** Every value learnt, before any variable's answer is applied. */
let learnt: readonly Known[] = [];
/** The chat model's answers, as the store keeps them, and the person's word (`config.envSecrets`). */
let judged = new Map<string, boolean>();
let yours: Readonly<Record<string, boolean>> = {};
const holdsSecret = (name: string): boolean => yours[name] ?? judged.get(name) ?? true;
const publish = (): void => { useKeptOut(learnt.filter((k) => k.variable === undefined || holdsSecret(k.variable))); };

/** What asking needs: where answers are kept, the person's word read now, and where a verdict is said. */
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
/** Whether the person was told the chat model now is asked nothing: told once a model. */
let toldUnasked = false;

/** How many names one question carries, and how long it may take. */
const NAMES_A_QUESTION = 50;
const ASK_MS = 120_000;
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

const settingsSaid = (names: readonly string[]): string =>
  `The chat model judged ${names.join(', ')} ${names.length === 1 ? 'a setting' : 'settings'}, not secrets: Briefy no longer hides their values or holds work that shows them. Workers are still not given them. To make one a secret again, set "envSecrets": { "<NAME>": true } in ${paths.config}.`;

const unaskedSaid = (id: string, names: readonly string[], why: string): string =>
  `${id} could not be asked whether ${names.length === 1 ? 'an environment variable holds a secret' : `${String(names.length)} environment variables hold secrets`} (${why}), so their values stay secrets: hidden, and holding work that shows them. It is asked again the next time briefy is opened. To settle one yourself, set "envSecrets": { "<NAME>": false } in ${paths.config}.`;

const doorlessSaid = (id: string, why: string): string =>
  `${id} is not asked whether environment variables hold secrets (${why}), so every value not yet answered stays a secret: hidden, and holding work that shows them. The chat model picked next is asked. To settle one yourself, set "envSecrets": { "<NAME>": false } in ${paths.config}.`;

/** One batch asked; why not, where the question failed. */
const askBatch = async (at: Chat, j: Judge, names: readonly string[]): Promise<string | null> => {
  const asked = await tryCatch(() => at.ask(questionOf(names), ANSWER_TOKENS, ASK_MS));
  const reply = asked.ok ? asked.value : err(asked.error.message);
  if (!reply.ok) return reply.error;
  names.forEach((n) => unanswered.add(n));
  const answers = answersIn(reply.value, names);
  for (const [name, secret] of answers) {
    const kept = j.store.judgeEnvName(name, secret);
    if (!kept.ok) log(`the answer for ${name} was not kept, so it is asked again at the next start: ${kept.error.message}`);
    judged.set(name, secret);
    unanswered.delete(name);
  }
  if (answers.size < names.length) log(`${at.c.id} answered ${String(answers.size)} of ${String(names.length)} environment variable names; the rest stay secrets`);
  publish();
  const settings = [...answers].filter(([name, secret]) => !secret && yours[name] === undefined).map(([name]) => name);
  if (settings.length > 0) j.said(settingsSaid(settings));
  return null;
};

/** Every learnt name no one has answered, put to the chat model, a batch at a time. */
const askNames = async (): Promise<void> => {
  const at = chat, j = judge;
  if (at === null || j === null) return;
  const names = [...new Set(learnt.flatMap((k) => k.variable ?? []))].filter((n) => yours[n] === undefined && !judged.has(n) && !flying.has(n) && !unanswered.has(n));
  const door = toolFreeDoor(at.c);
  if (!door.ok) {
    names.forEach((n) => unanswered.add(n));
    if (names.length > 0 && !toldUnasked) { toldUnasked = true; j.said(doorlessSaid(at.c.id, door.error)); }
    return;
  }
  names.forEach((n) => flying.add(n));
  const batches = Array.from({ length: Math.ceil(names.length / NAMES_A_QUESTION) }, (_v, i) => names.slice(i * NAMES_A_QUESTION, (i + 1) * NAMES_A_QUESTION));
  // The first question that fails ends this round: the rest would fail alike, and the person is told once.
  const failed = await batches.reduce<Promise<string | null>>((before, batch) => before.then((why) => why ?? askBatch(at, j, batch)), Promise.resolve(null)).finally(() => { names.forEach((n) => flying.delete(n)); });
  if (failed !== null) j.said(unaskedSaid(at.c.id, names.filter((n) => !judged.has(n) && !unanswered.has(n)), failed));
};
const asking = (): void => { void askNames().catch((cause: unknown) => { log(`environment variable names were not asked about: ${cause instanceof Error ? cause.message : String(cause)}`); }); };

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
  toldUnasked = false;
  asking();
};

/** Learnt from the environment the daemon started in. */
export const learnKeptOut = async (base: NodeJS.ProcessEnv = process.env): Promise<void> => { learnt = await keptOutOf(base); publish(); };

/** **A shell's environment, handed over** (`env.shell`, sent by `start.ts connectHere`): what it keeps out of workers
 *  joins what the daemon's own start did, so a secret exported after the daemon started is followed too. Nothing is
 *  forgotten until the daemon stops. The person's word is read again, and new names are asked about. */
export const takeShellEnv = async (params: unknown): Promise<Result<number, string>> => {
  const given = z.record(z.string(), z.string()).safeParse(params);
  if (!given.success) return err('env.shell needs {VARIABLE: value}');
  const [shell, word] = await Promise.all([keptOutOf(given.data), judge?.yours()]);
  // Read after the wait, so two shells handed over at once both count.
  const seen = new Set(learnt.map((k) => `${k.variable ?? ''}\0${k.value}`));
  const added = shell.filter((k) => !seen.has(`${k.variable ?? ''}\0${k.value}`));
  learnt = [...learnt, ...added];
  if (word !== undefined) yours = word;
  publish();
  asking();
  return ok(added.length);
};
