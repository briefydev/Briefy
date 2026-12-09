// `/eye` (T6 row 5): the one command that turns the local eye on and off, and says where it stands. It is the
// only door — nothing else downloads a model, and nothing downloads one without the card this raises (D18).
//
// `on`   one card naming the bytes, then the files fetched and checked (`eye-install.ts`); the config remembers
// `off`  the files deleted and the config written back — the machine as it was
// (none)  where it stands: on or off, installed or not, and what it costs a look
import { err, ok, type Result } from '../core/result.js';
import type { Config } from '../core/config.js';
import { eyeAvailable, eyeCard, eyeInstalled, eyeDir, installEye, MODEL_NAME, removeEye, type Fetcher } from './eye-install.js';

export type EyeSaidDeps = {
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  /** The card: the user's own yes, or no. */
  readonly ask: (what: string, options: readonly string[]) => Promise<string>;
  readonly fetcher?: Fetcher;
};

const YES = 'download';
const NO = 'no';

/** Measured 2026-09-19 on an M2 Pro (`notes/research-eyes-2026-09.md`): what a person should expect before
 *  they turn it on, so "it feels slower" is a number they already knew and not a surprise. */
const COST = 'a look costs about 1.2 s and nothing leaves this machine';

const statusLine = (o: { readonly on: boolean }): string => {
  if (!o.on) return `the local eye is off · looks go to the model that answers you · /eye on installs ${MODEL_NAME} (1.2 GB) and keeps every picture on this machine`;
  return eyeInstalled() ? `the local eye is on · ${MODEL_NAME} · ${eyeDir()} · ${COST}` : `the local eye is on but its files are gone from ${eyeDir()} — /eye on fetches them again`;
};

const turnOn = async (d: EyeSaidDeps): Promise<Result<string, string>> => {
  if (d.config().eye.local && eyeInstalled()) return ok(statusLine({ on: true }));
  const nowhere = eyeAvailable();
  if (nowhere !== '') return err(nowhere);
  // D18: never a byte without the card, and the card says the bytes.
  if ((await d.ask(eyeCard(), [YES, NO])) !== YES) return err('the local eye is off — nothing was downloaded');
  const got = await installEye(d.fetcher);
  if (!got.ok) return got;
  await d.save({ eye: { local: true } });
  return ok(`${got.value} · ${COST}`);
};

const turnOff = async (d: EyeSaidDeps): Promise<string> => {
  const said = removeEye();
  await d.save({ eye: { local: false } });
  return said;
};

/** The daemon's config and its writer, put here at boot — the same shape the browser's backends are reached
 *  through, and for the same reason: a slash command is handed a front, not a config file. */
type EyeDoor = Pick<EyeSaidDeps, 'config' | 'save'>;
let door: EyeDoor | null = null;
export const startEyeDoor = (d: EyeDoor): void => {
  door = d;
};

/** `/eye` as the front calls it: the door this daemon opened, and the user's own card. */
export const eyeSaidFor = (rest: readonly string[], ask: EyeSaidDeps['ask']): Promise<string> =>
  door === null ? Promise.resolve('eye: no config in this process') : eyeSaid(rest, { ...door, ask });

/** The row `/models` shows for it (D18): nothing at all unless it is on and on this machine. */
export const eyeModelRow = (): string => (door?.config().eye.local === true && eyeInstalled() ? `eye · local · ${MODEL_NAME} · ${COST}` : '');

export const eyeSaid = async (rest: readonly string[], d: EyeSaidDeps): Promise<string> => {
  const verb = rest[0] ?? '';
  if (verb === 'on') {
    const on = await turnOn(d);
    return on.ok ? on.value : on.error;
  }
  if (verb === 'off') return turnOff(d);
  if (verb === '' || verb === 'status') return statusLine({ on: d.config().eye.local });
  return `usage: /eye on · /eye off · /eye status — ${statusLine({ on: d.config().eye.local })}`;
};
