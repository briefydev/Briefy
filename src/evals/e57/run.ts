// E57 — adapter parity (plan §0f): one contract suite, run once per adapter this machine can spawn, so no worker
// is trusted more than another. CI has the scripted adapter; a machine with logins runs the real ones too — the
// same suite, the same verdicts (R22: nothing here requires a key). Each adapter: spawns inside the jail, asks the
// gate before it acts, ends its turn with a report the schema accepts, can be interrupted, and closes.
import { homedir } from 'node:os';
import { detectAuth } from '../../providers/auth.js';
import { adaptersFor } from '../../workers/index.js';
import type { PermissionRequest, WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { detectJailBackend, jailFor } from '../../workers/jail.js';
import { tempRepo } from '../../workers/fixture.js';
import { answersFor, vendorHomeFor } from '../../workers/vendor-home.js';
import { asMarkdown, type StructuredBrief } from '../../workers/render.js';
import { REPORT_PROMPT } from '../../workers/report.js';
import { spawnSync } from 'node:child_process';
import { askingAdapter, OK_COLUMN, ratio, runEval, sampleOf, spawnBase, viaEgress, write, type Sample } from '../kit.js';

type Metrics = { readonly spawned: boolean; readonly asked: boolean; readonly reported: boolean; readonly interrupted: boolean; readonly closed: boolean; readonly jailed: boolean };

/** The brief as the runner hands it over (legs.ts): structure in, the adapter's own rendering out — a terminal
 *  worker learns where its report goes from that rendering and from nothing else (M17 17.2). */
const BRIEF: StructuredBrief = { intent: { task: 'Create hello.txt containing "hello" and commit it on the current branch.', constraints: [], doneWhen: ['hello.txt is committed'], mode: 'implement' }, prefix: [], context: [], rules: [], contract: REPORT_PROMPT };
const TURN_MS = 240_000;
const NAME_WIDTH = 14;
const CONTRACT: readonly (keyof Metrics)[] = ['spawned', 'asked', 'reported', 'interrupted', 'closed', 'jailed'];

const step: PermissionRequest = { tool: 'Write', input: { file_path: 'hello.txt' }, what: 'Write hello.txt', blastRadius: 'one file in the worktree', reversible: true };

const suite = async (adapter: WorkerAdapter, cwd: string): Promise<Metrics> => {
  const backend = detectJailBackend();
  // The private vendor home the pool seeds (the login, and since 17.2 the hooks and the report): the jail opens it.
  const workerId = `e57-${adapter.capability.id}`;
  const vendorHome = vendorHomeFor(workerId, adapter.capability.id);
  // Its web traffic through the egress proxy and the login doors, as the daemon's pool sends it (task row 26).
  const egress = await viaEgress(adapter.capability.network === 'self' ? 'https' : 'none', workerId);
  const jail = jailFor({ backend: backend.ok ? backend.value : 'off', worktree: cwd, writable: [], net: egress.net, proxy: egress.proxy, home: homedir(), denied: [], guarded: [], vendor: vendorHome === null ? [] : [vendorHome], ...answersFor(vendorHome) });
  let asked = false;
  const worker = adapter.spawn({
    workerId,
    cwd,
    mode: 'implement',
    ...spawnBase({ jail, vendorHome }),
    ...egress.spawn,
    onPermission: () => {
      asked = true;
      return Promise.resolve('allow');
    },
  });
  let reported = false;
  const events: WorkerEvent[] = [];
  for await (const ev of worker.send((worker.capability.render ?? asMarkdown)(BRIEF), AbortSignal.timeout(TURN_MS))) {
    events.push(ev);
    if (ev.type === 'output' && ev.output.kind === 'report') reported = true;
  }
  const interrupted = await worker.interrupt().then(() => true, () => false);
  const closed = await worker.close().then(() => true, () => false);
  // Jailed means a jail ran: the same wrap the adapter got refuses a write outside — the scripted adapter spawns
  // nothing itself, so the probe is what proves the boundary it was handed (R20 review, M10).
  const probe = jail.wrap('/bin/sh', ['-c', `echo x > ${homedir()}/briefy-e57-probe`]);
  const jailed = backend.ok && backend.value !== 'off' && spawnSync(probe.file, [...probe.args], { encoding: 'utf8' }).status !== 0;
  return { spawned: events.length > 0, asked, reported, interrupted, closed, jailed };
};

await runEval<Metrics>({
  id: 'e57',
  casesPath: 'src/evals/sets/e57.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'contract', label: 'contract points met', align: 'right' }],
  footer: 'gate: every adapter this machine can spawn meets the same contract — spawn in the jail, ask, report, interrupt, close',
  run: async () => {
    // The scripted adapter proves the suite in CI; the real adapters run in the vendor set (scripts/evals.sh vendor),
    // where a login is expected and a four-minute turn is the cost of a real answer (R22).
    const vendor = process.env['BRIEFY_EVAL_SET'] === 'vendor';
    const adapters: readonly WorkerAdapter[] = [askingAdapter([step], []), ...(vendor ? adaptersFor(await detectAuth()) : [])];
    const groups = [];
    for (const adapter of adapters) {
      const m = await suite(adapter, await tempRepo());
      const met = CONTRACT.filter((k) => m[k]).length;
      const ok = met === CONTRACT.length;
      write(`  ${ok ? 'ok ' : 'BAD'} ${adapter.capability.id.padEnd(NAME_WIDTH)} ${CONTRACT.map((k) => `${k}${m[k] ? '✓' : '✗'}`).join(' ')}`);
      const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e57', candidate: adapter.capability.id, caseId: 'e57-01', ok, metrics: m })];
      groups.push({ candidate: adapter.capability.id, samples, row: { n: ratio(ok ? 1 : 0, 1), contract: ratio(met, CONTRACT.length) }, pass: ok });
    }
    return groups;
  },
});
