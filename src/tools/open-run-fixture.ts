// Test-only: an open worker's run, its launch and the real gate around a stand-in for its model.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBus, type Stamped } from '../core/events.js';
import type { Profile } from '../core/profile.js';
import { createAsker } from '../harness/ask.js';
import { freshStore } from '../harness/fixture.js';
import { permissionGate } from '../harness/permissions.js';
import { callsThenReport } from '../harness/request-fixture.js';
import type { Provider } from '../providers/types.js';
import type { WorkerAdapter, WorkerRef } from '../workers/adapter.js';
import { rawSpawn } from '../workers/fixture.js';
import { rawAdapter } from '../workers/raw.js';
import type { TerminalEnvironment } from '../workers/terminal-env.js';
import { branchesIn, remotePair } from './fixture.js';
import { workerLaunch } from './worker-launch.js';

const REF: WorkerRef = { workerId: 'w1', taskId: '1', mode: 'implement', open: true };
const local = (model: Provider): WorkerAdapter => rawAdapter({ id: 'raw-ollama', model: 'stand-in', window: 100_000, quota: 'plan', open: () => model });

type Ran = { readonly work: string; readonly remote: string; readonly cards: readonly string[]; readonly parked: readonly string[]; readonly answers: readonly string[]; readonly branches: string };
type Run = { readonly dial?: Profile; readonly reply?: string; readonly adapter?: (model: Provider) => WorkerAdapter; readonly terminal?: TerminalEnvironment };
/** An open raw worker whose model runs `commands`, or makes the calls given, one a round, in a repo with a `ship.sh` that
 *  pushes and a `.env` that holds a key: the cards raised, each answered `reply`, what was parked, what each command
 *  answered, and the remote's branches after them all. `adapter`: the one that runs it, given the model; `terminal`: the
 *  one its work was typed in. */
export const openRun = async (commands: readonly (string | { readonly name: string; readonly input: unknown })[], o: Run = {}): Promise<Ran> => {
  const { work, remote } = await remotePair(), store = freshStore(), bus = createBus(), asker = createAsker(bus);
  await writeFile(join(work, 'ship.sh'), 'git push origin HEAD:main\n');
  await writeFile(join(work, '.env'), 'SERVICE_KEY=held\n');
  const cards: string[] = [], parked: string[] = [], answers: string[] = [];
  bus.subscribe((e: Stamped) => {
    if (e.type === 'supervisor.decided' && e.outcome === 'parked') parked.push(e.what);
    if (e.type !== 'question.asked') return;
    cards.push(e.text);
    asker.answer(e.questionId, o.reply ?? 'allow');
  });
  const gate = permissionGate({ store, bus, asker, repo: work, profile: () => o.dial ?? 'auto-edits', dialledHere: () => true, unfenced: (ref) => ref.open === true });
  const spawn = rawSpawn({ cwd: work, onPermission: () => Promise.resolve('deny') });
  const worker = (o.adapter ?? local)(callsThenReport(commands.map((c) => (typeof c === 'string' ? { name: 'bash', input: { command: c } } : c)), answers)).spawn({ ...spawn, terminal: o.terminal, ...workerLaunch.launch(work, (req, signal) => gate(REF, req, signal)) });
  try {
    for await (const e of worker.send('ship it')) if (e.type === 'error') throw new Error(e.message);
    return { work, remote, cards, parked, answers, branches: branchesIn(remote) };
  } finally { await worker.close(); store.close(); }
};
