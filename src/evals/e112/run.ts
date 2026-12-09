// E112 — a client whose daemon went away says so and comes back (T36, tasks 2026-09-20). The owner's screen held
// its last frame for an hour after `dev:restart` swapped the daemon under it: no socket, every call pending for
// ever, "open linkedin.com" echoed and never sent. This is the gate: a real daemon on a unix socket with a
// scripted worker behind it, the real client (`ui/client.ts` → `engine/loop.ts` on a fake terminal) booted as
// `cli.ts open()` boots it — then the daemon killed under it, a line typed meanwhile, and the daemon started
// again on the same path. Every claim is read off the frame the terminal would show and the events the wire
// carried; a red check quotes the frame's last rows.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Stamped } from '../../core/events.js';
import { sleep } from '../../core/time.js';
import { fakeTerm } from '../../engine/fake.js';
import type { Client as App } from '../../engine/loop.js';
import { BACK } from '../../engine/reconnect.js';
import { connect, type Client } from '../../ui/client.js';
import { GONE } from '../../ui/status.js';
import { tempRepo } from '../../workers/fixture.js';
import { openClient } from '../client-fixture.js';
import { listen, scoreChecks, standUp, type Check, type Listening, type Metrics } from '../daemon-fixture.js';
import { askingAdapter, NO_AUTH, OK_COLUMN, runEval, write } from '../kit.js';
import { KEY, lastRows, PUSH, screen, type, until } from '../e90/stand.js';

/** The owner's window. */
const SIZE = { cols: 120, rows: 40 } as const;
const STEPS = ['card', 'gone', 'typed', 'back', 'sent-once', 'hidden-card'] as const;
type Step = (typeof STEPS)[number];
const caseId = (step: Step): string => `e112-${step}`;

/** Typed with the composer's `delegate:` prefix — the `+` dialog spelled out — so no line reaches a model: this
 *  runs on CI with no login. Three lines: one before the kill, one while the daemon is gone, one under a hidden card. */
const FIRST = 'add a hello function to hello.mjs';
const WHILE_GONE = 'add a farewell function to bye.mjs';
const UNDER_CARD = 'add a greet function to greet.mjs';
const typedAsTask = (line: string): string => `delegate: ${line}`;

/** The card's own legend: on screen exactly while a card is drawn. */
const CARD_UP = 'esc hide';
const ASKING = 'is asking';
/** The composer's own words at boot, and the first-run picker's — up over the composer on a fresh home whose
 *  default is not a plan sign-in, and closed with Esc before the first line. */
const INVITE = 'Ask Briefy, or / for commands';
const PICKER = 'model for briefy';

/** The gate's clocks, from the spec: gone said within 6 s of the kill, attached within 3 s of the return. */
const GONE_WITHIN_MS = 6_000;
const BACK_WITHIN_MS = 3_000;
/** A worker's card after a task line, and a task filed after a queue flush: the daemon's own pace, not the gate's. */
const WAIT_MS = 15_000;
/** How long a line is watched for a second filing after it was filed once. */
const DOUBLE_WATCH_MS = 1_500;
/** The keys take this long to settle in the decoder (`e90/stand.ts type`); a queued line shows after the same. */
const SETTLE_MS = 80;

type Stand = {
  readonly app: App;
  readonly term: ReturnType<typeof fakeTerm>;
  readonly heard: readonly Stamped[];
  readonly kill: () => Promise<void>;
  readonly again: () => Promise<void>;
  readonly close: () => Promise<void>;
};

/** The daemon and the client, up. The worker asks leave for a push (E90's own card, `PUSH`) and waits on the
 *  answer for as long as the daemon lives — which is what keeps a card pending across the kill. Every socket
 *  the client opens — the first, and each one `again` opens after the kill — is listened to, so `heard` is the
 *  whole wire's word across the outage. */
const stand = async (): Promise<Stand> => {
  const folder = await tempRepo(join(await mkdtemp(join(tmpdir(), 'e112-')), 'repo'));
  const stood = await standUp(folder, { workers: 'cold', adapters: [askingAdapter([PUSH], [])], supervisor: [], auth: NO_AUTH });
  await stood.repos.all()[0]?.tasks.setReviewMode('off');
  let socket: Listening = await listen(stood, 'b112-');
  const heard: Stamped[] = [];
  const opened: Client[] = [];
  const open = async (): Promise<ReturnType<typeof connect> extends Promise<infer R> ? R : never> => {
    const c = await connect(socket.path);
    if (c.ok) {
      opened.push(c.value);
      c.value.onEvent((e) => {
        heard.push(e);
      });
    }
    return c;
  };
  const first = await open();
  if (!first.ok) throw new Error(first.error);
  const term = fakeTerm(SIZE);
  const { app } = await openClient(first.value, folder, term, open);
  return {
    app,
    term,
    heard,
    kill: () => socket.kill(),
    again: async () => {
      socket = await listen(stood, 'b112-', socket.path);
    },
    close: async () => {
      app.quit();
      for (const c of opened) c.close();
      await socket.close();
      await stood.close();
    },
  };
};

const has = (st: Stand, text: string): boolean => screen(st).includes(text);

/** E90's wait, with the time it took beside the answer: the number the gate's two clocks are read against. */
const timed = async (st: Stand, cond: () => boolean, ms: number): Promise<{ readonly ok: boolean; readonly ms: number }> => {
  const start = Date.now();
  const ok = await until(st, cond, ms);
  return { ok, ms: Date.now() - start };
};

const filed = (st: Stand, line: string): number => st.heard.filter((e) => e.type === 'task.created' && e.brief.includes(line)).length;
const cards = (st: Stand): number => st.heard.filter((e) => e.type === 'question.asked').length;

type Note = (step: Step, what: string, ok: boolean) => void;

/** 1. A task line; its worker asks; the card is on screen. What the kill will be under. */
const card = async (st: Stand, note: Note): Promise<boolean> => {
  const booted = await until(st, () => has(st, INVITE), WAIT_MS);
  note('card', 'the composer\'s invitation is on screen', booted);
  if (has(st, PICKER)) await type(st, KEY.esc);
  await type(st, typedAsTask(FIRST));
  await type(st, KEY.enter);
  const up = await until(st, () => filed(st, FIRST) === 1 && has(st, ASKING) && has(st, CARD_UP), WAIT_MS);
  note('card', 'the line is filed as #1 and its worker\'s card is drawn', up);
  return up;
};

/** 2. The daemon killed under the attached client: within 6 s the bar says so. */
const gone = async (st: Stand, note: Note): Promise<boolean> => {
  await st.kill();
  const said = await timed(st, () => has(st, GONE), GONE_WITHIN_MS);
  write(`  the bar said "${GONE}" ${String(said.ms)} ms after the kill`);
  note('gone', `the bar says "${GONE}" within 6 s of the kill (${String(said.ms)} ms)`, said.ok);
  return said.ok;
};

/** 3. A line typed while the daemon is gone: kept and shown as queued, filed nowhere yet. */
const typed = async (st: Stand, note: Note): Promise<boolean> => {
  await type(st, typedAsTask(WHILE_GONE));
  await type(st, KEY.enter);
  await sleep(SETTLE_MS);
  const kept = has(st, WHILE_GONE) && filed(st, WHILE_GONE) === 0;
  note('typed', 'the line typed while gone is on the screen as queued, and filed nowhere', kept);
  note('typed', 'the bar still says the daemon is gone', has(st, GONE));
  return kept;
};

/** 4. A daemon started again on the same path: within 3 s the client is attached, its pending card restored. */
const back = async (st: Stand, note: Note): Promise<boolean> => {
  const before = cards(st);
  await st.again();
  const attached = await timed(st, () => !has(st, GONE) && has(st, BACK), BACK_WITHIN_MS);
  write(`  the corner said "${BACK}" ${String(attached.ms)} ms after the daemon listened again`);
  note('back', `the bar stops saying gone and the corner says "${BACK}" within 3 s of the return (${String(attached.ms)} ms)`, attached.ok);
  const restored = await until(st, () => has(st, ASKING) && has(st, CARD_UP), BACK_WITHIN_MS);
  note('back', 'the pending card is on screen again, from the daemon\'s own status — not re-asked on the wire', restored && cards(st) === before);
  return attached.ok;
};

/** 5. The line typed in between is sent once: filed as a task after the return, and never a second time. */
const sentOnce = async (st: Stand, note: Note): Promise<boolean> => {
  const once = await until(st, () => filed(st, WHILE_GONE) >= 1, WAIT_MS);
  note('sent-once', 'the line typed while gone is filed once the daemon is back', once);
  await sleep(DOUBLE_WATCH_MS);
  st.app.flush();
  note('sent-once', 'and exactly once', filed(st, WHILE_GONE) === 1);
  note('sent-once', 'the first task is still #1 on the rebuilt screen', has(st, '#1'));
  return once;
};

/** 6. Row 3, live: a card put away with Esc, a line typed under it — Enter sends the line, the card stays hidden. */
const hiddenCard = async (st: Stand, note: Note): Promise<boolean> => {
  const up = await until(st, () => has(st, CARD_UP), WAIT_MS);
  await type(st, KEY.esc);
  const hidden = !has(st, CARD_UP);
  note('hidden-card', 'Esc puts the card away', up && hidden);
  await type(st, typedAsTask(UNDER_CARD));
  await type(st, KEY.enter);
  const sent = await until(st, () => filed(st, UNDER_CARD) === 1, WAIT_MS);
  note('hidden-card', 'Enter on the typed line sends it — filed as a task, not swallowed by the hidden card', sent);
  return sent;
};

const run = async (st: Stand): Promise<readonly Check[]> => {
  const results: Check[] = [];
  const note: Note = (step, what, ok) => {
    results.push([caseId(step), ok ? what : `${what} — frame: ${lastRows(st)}`, ok]);
  };
  const steps: readonly (readonly [Step, (st: Stand, note: Note) => Promise<boolean>])[] = [['card', card], ['gone', gone], ['typed', typed], ['back', back], ['sent-once', sentOnce], ['hidden-card', hiddenCard]];
  for (const [step, go] of steps) {
    if (!(await go(st, note))) {
      note(step, 'the steps after this one were not reached', false);
      break;
    }
  }
  return results;
};

await runEval<Metrics>({
  id: 'e112',
  casesPath: 'src/evals/sets/e112.jsonl',
  defaultLimit: STEPS.length,
  columns: [OK_COLUMN, { key: 'steps', label: 'steps held', align: 'right' }],
  footer: 'gate: the daemon killed under an attached client → within 6 s the bar says it; a daemon started again → within 3 s the client is attached, its pending card restored, a line typed in between is sent once; a line typed under a hidden card is sent',
  run: async (cases) => {
    const st = await stand();
    let results: readonly Check[] = [];
    try {
      results = await run(st);
    } finally {
      await st.close();
    }
    return scoreChecks({ evalId: 'e112', candidate: 'daemon-gone', title: 'a client whose daemon went away says so and comes back', cases, results });
  },
});
