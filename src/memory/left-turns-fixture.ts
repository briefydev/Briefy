// A daemon's chat as its store keeps it, left mid-turn: a finished turn of each entry, then one of every kind still
// answering, in two repos that count their turns alike. `left-turns.test.ts` runs it as a process and kills it there.
import { createBus, type EventBus } from '../core/events.js';
import { toolCtx } from '../tools/fixture.js';
import { tools } from '../tools/index.js';
import { askingPermits, createDispatcher } from '../harness/dispatch.js';
import { local } from '../harness/front-local.js';
import { runTurn } from '../harness/turn.js';
import { openStore } from './store.js';

const never = new Promise<never>(() => undefined);
const store = openStore(process.argv[2] ?? '');
if (!store.ok) throw store.error;
// Kept before it is said, as the daemon's own bus keeps it (`harness/boot.ts`).
const root = createBus((event) => store.value.nextSeq(event, { persist: true }), undefined, { told: store.value.lastSeq() });
const context = toolCtx();
const dispatcher = createDispatcher({ registry: tools(), bus: root, permits: askingPermits, context: () => context });

/** A chat turn on a model that says one word and then, where it `hangs`, never ends its answer. */
const asked = (bus: EventBus, turnId: string, o: { readonly hangs: boolean }): ReturnType<typeof runTurn> =>
  runTurn({
    turnId, kind: 'chat', input: `line ${turnId}`, history: [], dispatcher, bus, request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' },
    provider: {
      id: 'openai', toolMode: 'none', keepsHistory: false, close: () => Promise.resolve(),
      stream: async function* () {
        yield { type: 'delta', text: 'so far' };
        if (o.hangs) await never;
        yield { type: 'done', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, finish: 'stop', providerTtftMs: null };
      },
    },
  });

const REPOS = ['/repos/a', '/repos/b'];
const [a, b] = [root.forRepo('/repos/a'), root.forRepo('/repos/b')];
await asked(a, 'first', { hangs: false });
await local({ bus: a }, 'second', { kind: 'command', input: '/status', answer: () => 'fine' });
const answering = new Set<string>();
root.subscribe((e) => {
  if (e.type !== 'turn.delta' || e.turnId !== 'left') return;
  answering.add(e.repo ?? '');
  // Every turn has begun and both models have said their first words: the moment the daemon is killed at.
  if (REPOS.every((repo) => answering.has(repo))) process.stdout.write('running\n');
});
for (const kind of ['memory', 'command', 'task', 'unknown', 'event'] as const) void local({ bus: a }, `left-${kind}`, { kind, input: `line of ${kind}`, answer: () => never });
// The two repos count their turns alike: one id, two turns.
void asked(a, 'left', { hangs: true });
// One browser goal of it was pressing, and one was done.
a.emit({ type: 'turn.acted', turnId: 'left', goal: 'g1', said: 'these may have run: click "Send"' });
for (const said of ['these may have run: click "Add"', '']) a.emit({ type: 'turn.acted', turnId: 'left', goal: 'g2', said });
void asked(b, 'left', { hangs: true });
const AWAKE_MS = 1000;
setInterval(() => undefined, AWAKE_MS);
