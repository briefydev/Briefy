// The local eye (T6 row 5, D18): the same look as the cloud's, answered on this machine, for a person who
// wants no picture of their screen to leave it. It is an **opt-in** — `/eye on` and one card (`eye-install.ts`)
// — and nobody who did not ask for it carries a byte of it.
//
// It costs what the measurement said it costs: about 1.2 s a look on an M2 Pro, which is why the look is made
// rare, early and once (`eye.ts`) rather than made faster. The server runs **only while a goal is looking**:
// started at the first look of a goal, stopped when the goal ends, so the 1.2 GB of weights are in this
// machine's memory for the seconds they are earning their keep and not a minute more.
import { execFile, type ChildProcess } from 'node:child_process';
import { EYE } from '../core/budgets.js';
import { sleep } from '../core/time.js';
import { freePort } from '../workers/env.js';
import { eyeInstalled, MODEL_NAME, mmprojPath, modelPath, serverPath } from './eye-install.js';
import { LOOK_PROMPT, type LocalEye } from './eye.js';

/** How long the server is given to load the weights and answer its first health check. */
const UP_MS = 60_000;
const POLL_MS = 200;
/** What the server is told to keep: one look's picture and its answer, and no conversation. */
const CONTEXT = 4096;

export type EyeDeps = {
  /** Whether the user turned it on: the config's `eye.local`, read at the call. */
  readonly on: () => boolean;
  readonly log: (line: string) => void;
  /** A test's server in place of the real one: the port it answers on. */
  readonly port?: number;
};

type Server = { readonly port: number; readonly child: ChildProcess | null };

const healthy = async (port: number): Promise<boolean> => {
  try {
    const res = await fetch(`http://127.0.0.1:${String(port)}/health`);
    return res.ok;
  } catch {
    return false;
  }
};

/** The server up and answering, or a reason. Its stdout and stderr go nowhere: llama.cpp is chatty, and the
 *  only thing the daemon wants from it is an answer on a port. */
const start = async (log: EyeDeps['log']): Promise<Server | null> => {
  const port = await freePort();
  const child = execFile(serverPath(), ['--model', modelPath(), '--mmproj', mmprojPath(), '--port', String(port), '--host', '127.0.0.1', '--ctx-size', String(CONTEXT), '--log-disable'], { windowsHide: true });
  child.stdout?.resume();
  child.stderr?.resume();
  const until = Date.now() + UP_MS;
  while (Date.now() < until) {
    if (await healthy(port)) {
      log(`browser: the local eye is up · ${MODEL_NAME} · port ${String(port)}`);
      return { port, child };
    }
    if (child.exitCode !== null) break;
    await sleep(POLL_MS);
  }
  child.kill();
  log(`browser: the local eye did not come up within ${String(UP_MS)} ms — the goal looks with the cloud instead`);
  return null;
};

/** Holo's own contract (`hub.hcompany.ai/models-api/element-localization`): temperature 0, the picture first,
 *  the question after it, and the answer alone. The question is the eye's — what is this control called — and
 *  the picture is the crop the eye cut. */
const ask = async (port: number, prompt: string, crop: string): Promise<string> => {
  const body = {
    model: MODEL_NAME,
    temperature: 0,
    max_tokens: EYE.nameTokens,
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${crop}` } }, { type: 'text', text: prompt }] }],
  };
  const res = await fetch(`http://127.0.0.1:${String(port)}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) return '';
  const said: unknown = await res.json();
  const choice: unknown = typeof said === 'object' && said !== null ? Reflect.get(said, 'choices') : null;
  const first: unknown = Array.isArray(choice) ? choice[0] : null;
  const message: unknown = typeof first === 'object' && first !== null ? Reflect.get(first, 'message') : null;
  const content: unknown = typeof message === 'object' && message !== null ? Reflect.get(message, 'content') : null;
  return typeof content === 'string' ? content : '';
};

/** The local eye this process has, if the user turned one on. `stop` is the goal ending: the weights leave
 *  memory with the goal that needed them. */
export type Local = LocalEye & { readonly stop: () => void };

export const localEyeOn = (d: EyeDeps): Local => {
  let server: Promise<Server | null> | null = null;
  const up = (): Promise<Server | null> => {
    server ??= d.port === undefined ? start(d.log) : Promise.resolve({ port: d.port, child: null });
    return server;
  };
  return {
    on: () => d.on() && (d.port !== undefined || eyeInstalled()),
    name: async (crop) => {
      const s = await up();
      if (s === null) return '';
      return ask(s.port, LOOK_PROMPT, crop).catch(() => '');
    },
    stop: () => {
      const going = server;
      server = null;
      void going?.then((s) => s?.child?.kill());
    },
  };
};

/** The daemon's one local eye, or null in a process that started none — the same shape `backendFor` has. */
let running: Local | null = null;
export const localEye = (): Local | null => running;
export const startLocalEye = (d: EyeDeps): Local => {
  running = localEyeOn(d);
  return running;
};
