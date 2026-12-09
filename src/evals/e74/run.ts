// E74 — a named model is a model the vendor will run (R23, M16 16.5). The role table names an `adapter:model`
// and that name rides to the spawn; nothing asserted that a vendor accepts it. `--model` appeared exactly twice
// in the tree — once in a comment promising this eval, once where it is used — and the promise was never kept:
// three of the four models one plan login declares had never been passed to a real CLI by any suite, because
// every implement spawn omitted the flag entirely. This is that gate.
//
// Two failures it must tell apart, because the answer differs. A **name** the vendor does not know is our bug:
// the dated list in `workers/roles.ts` has drifted and the table is naming something that does not exist. A name
// it knows but this *plan* does not carry — measured 2026-09-04: one tier of a plan login answers "you've
// reached your limit" — is not a bug at all, and must not fail the run, or the gate would go red on a login that
// is working perfectly. It is reported, so a role that would spawn on it is a known risk rather than a surprise.
//
// Vendor-set (R22): real logins, one short turn per model, no key required and none asked for.
import { detectAuth } from '../../providers/auth.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { detectedJail, netFor } from '../../workers/jail.js';
import { adaptersFor } from '../../workers/index.js';
import { answersFor, vendorHomeFor } from '../../workers/vendor-home.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { homedir } from 'node:os';
import { allPass, orNoAdapters, runEval, sampleOf, spawnBase, viaEgress, write, type Sample } from '../kit.js';

type Metrics = { readonly known: boolean; readonly entitled: boolean; readonly said: string };

/** One turn, one word: this asks whether the vendor will *run* the model, not whether it can code. */
const LINE = 'reply with the single word ok';
const TURN_MS = 120_000;
const SAID_MAX = 90;

/** What the vendor says when it knows the model but this login may not use it. Dated (R23): measured against the
 *  live CLIs on 2026-09-04. A phrase we do not recognise is treated as *unknown*, which fails — the safe way
 *  round, because a new entitlement message should make someone read it rather than quietly pass. */
const LIMITED = /\b(usage limit|reached your .* limit|upgrade|not available on your plan|insufficient (quota|credit))/iu;

const first = (events: readonly WorkerEvent[], kind: WorkerEvent['type']): WorkerEvent | undefined => events.find((e) => e.type === kind);

/** Did the vendor run it? A terminal worker's prose goes to its *screen*, never to a text event, and a one-word
 *  prompt writes no report — so neither is the signal. `usage` is: both adapters emit it when a turn completes
 *  (the stop hook, `turn.completed`), which is exactly the claim "this model ran". Reading it any other way
 *  scored three working models as rejected on the first run of this eval. */
const ran = (events: readonly WorkerEvent[]): boolean => events.some((e) => e.type === 'usage' || e.type === 'text' || e.type === 'output');

const reasonOf = (events: readonly WorkerEvent[]): string => {
  const e = first(events, 'error');
  return e?.type === 'error' ? e.message : '';
};

const textOf = (events: readonly WorkerEvent[]): string => {
  const e = first(events, 'text');
  return e?.type === 'text' ? e.text : '';
};

const tryModel = async (adapter: WorkerAdapter, model: string, cwd: string): Promise<Metrics> => {
  const workerId = `e74-${adapter.capability.id}-${model}`;
  // The vendor home must be in the jail's writable set or the CLI's own hooks cannot write, its session never
  // starts, and every model reads as rejected at the boot budget — the pool does exactly this at every spawn.
  const home = vendorHomeFor(workerId, adapter.capability.id);
  // Its web traffic through the egress proxy and the login doors, as the daemon's pool sends it (task row 26).
  const egress = await viaEgress(netFor(adapter.capability.network, 'implement'), workerId);
  const jail = detectedJail({ worktree: cwd, writable: [], guarded: [], vendor: home === null ? [] : [home], ...answersFor(home), net: egress.net, proxy: egress.proxy, home: homedir(), denied: [] });
  if (!jail.ok) return { known: false, entitled: false, said: jail.error };
  const worker = adapter.spawn({ workerId, cwd, mode: 'implement', ...spawnBase({ jail: jail.value, vendorHome: home }), ...egress.spawn, model });
  const events: WorkerEvent[] = [];
  try {
    for await (const ev of worker.send(LINE, AbortSignal.timeout(TURN_MS))) events.push(ev);
  } catch (cause: unknown) {
    events.push({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) });
  }
  await worker.close();
  // The vendor's own words, wherever it put them: a limit is often prose on the way out, not an error.
  const said = `${reasonOf(events)} ${textOf(events)}`.trim();
  const limited = LIMITED.test(said);
  return { known: ran(events) || limited, entitled: ran(events) && !limited, said: said.slice(0, SAID_MAX) };
};

const models = (a: WorkerAdapter): readonly string[] => a.capability.models;

await runEval<Metrics>({
  id: 'e74',
  casesPath: 'src/evals/sets/e74.jsonl',
  defaultLimit: 1,
  columns: [
    { key: 'n', label: 'known/n', align: 'right' },
    { key: 'entitled', label: 'entitled', align: 'right' },
  ],
  footer: 'gate: every model a role can name is a model its vendor knows; a name the plan does not carry is reported, not failed',
  run: async () => {
    const adapters = adaptersFor(await detectAuth());
    const cwd = await fixtureRepo({ 'README.md': 'e74\n' }, 'fixture');
    const groups = [];
    for (const adapter of adapters) {
      const id = adapter.capability.id;
      const samples: Sample<Metrics>[] = [];
      for (const model of models(adapter)) {
        const m = await tryModel(adapter, model, cwd);
        write(`  ${id}:${model} — ${m.known ? (m.entitled ? 'runs it' : `known, not on this plan: ${m.said}`) : `UNKNOWN NAME: ${m.said}`}`);
        samples.push(sampleOf({ evalId: 'e74', candidate: id, caseId: `e74-${id}-${model}`, ok: m.known, metrics: m }));
      }
      if (samples.length > 0) groups.push(allPass(id, samples, { entitled: String(samples.filter((s) => s.metrics.entitled).length) }));
    }
    return orNoAdapters(groups, { entitled: '-' });
  },
});
