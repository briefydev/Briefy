// Whether the way out of a Linux sandbox comes up in it. Its network is its own, and a forwarder that Briefy's own program
// runs inside carries the proxy in (`forward.ts`). Where that program does not run there, every command has no network,
// and its tools say only that they could not connect. So the jail is asked, by a command of Briefy's that ends in an
// answer: nothing the task runs writes it. The cause is the machine's, never the task's: once the way is up, it is asked
// again only where the program's file has gone since.
import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { READY } from './forward.js';
import { jailSpecOf, type Jail } from './jail.js';
import { RUNTIME } from './jail-home.js';
import { carriedIn } from './jail-net.js';

/** The answers of `ASK`, as exit codes; any other says nothing of the way. */
const UP = 0, SILENT = 3, UNOPENED = 4;
/** How long the look waits on for a forwarder still starting, in steps of GNU sleep's: 10 s, past the 2 s the jail has
 *  waited already (`jail.ts HOLD`). A program that could not be opened is not waited for. */
const ASK_STEPS = 200, ASK_STEP_S = '0.05';
const ASK = `[ -x "$0" ] || [ -e ${READY} ] || exit ${String(UNOPENED)}; i=0; while [ ! -e ${READY} ]; do [ $i -lt ${String(ASK_STEPS)} ] || exit ${String(SILENT)}; sleep ${ASK_STEP_S}; i=$((i+1)); done; exit ${String(UP)}`;
/** Past both waits. */
const ASK_MS = 20_000;
const SAID: ReadonlyMap<number | null, string> = new Map([
  [UNOPENED, `its sandbox has no network: Briefy's own program, ${RUNTIME}, could not be opened in it — if that file was moved or removed, run \`briefy restart\``],
  [SILENT, `its sandbox has no network: Briefy's own program, ${RUNTIME}, did not open the way out in time — the next task's sandbox is looked at again`],
]);

/** `signal`: the daemon is stopping, or the repo was left. `say`: puts a line on the task's row. */
type Look = { readonly jail: Jail; readonly cwd: string; readonly taskId: string; readonly signal: AbortSignal; readonly say: (line: string) => void };

const asked = ({ jail, cwd, signal }: Look): Promise<number | null> => {
  const { file, args } = jail.wrapWorker('/bin/sh', ['-c', ASK, RUNTIME]);
  return new Promise((resolve) => {
    execFile(file, [...args], { cwd, signal, timeout: ASK_MS, killSignal: 'SIGKILL', env: { PATH: process.env['PATH'] } }, (e) => { resolve(e === null ? UP : typeof e.code === 'number' ? e.code : null); });
  });
};
/** A no is asked again: a machine under load may have been late once. */
const askedTwice = async (o: Look): Promise<number | null> => { const first = await asked(o); return SAID.has(first) ? asked(o) : first; };

let up = false, asking: Promise<number | null> | null = null;
const told = new Set<string>();
const stillThere = async (): Promise<boolean> => (await tryCatch(() => access(RUNTIME, constants.X_OK))).ok;

/** Whether this jail's network comes in through a forwarder. */
const carried = (jail: Jail): boolean => { const spec = jailSpecOf(jail); return spec?.backend === 'bwrap' && carriedIn(spec).length > 0; };

const look = async (o: Look): Promise<void> => {
  if (!carried(o.jail) || told.has(o.taskId) || (up && await stillThere())) return;
  asking ??= askedTwice(o).finally(() => { asking = null; });
  const found = await asking, line = SAID.get(found);
  up = found === UP;
  if (line === undefined || o.signal.aborted || told.has(o.taskId)) return;
  told.add(o.taskId);
  o.say(line);
};
/** **Looks at the way out of a task's sandbox**, beside its worker's start, which never waits for it: one that did not
 *  come up is said on the task, once. */
export const seeWayOut = async (o: Look): Promise<void> => {
  const looked = await tryCatch(() => look(o));
  if (!looked.ok) log(`the way out of a sandbox was not looked at: ${looked.error.message}`);
};
