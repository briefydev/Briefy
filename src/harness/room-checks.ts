// Quiet checks (rooms P2, task row 6; the reference's "quiet checks: run on agent Stop, surface at the developer's
// next breakpoint"): a room's turn that changed a file ends, and the repo's own checks run on its checkout, inside its
// jail, while nobody waits — its row says `checks running`, then `checks ✓` or `checks ✗ <name>`. A failure is a
// card, and a card waits for your breakpoint (`ui/breakpoint.ts`): it says what failed and offers a draft for the
// agent, put into the room's own prompt as one paste and never sent — you read it and send it, or you do not. Nothing
// is injected into the agent: proactive help disrupts unless it shows itself and waits its turn (the reference's
// A15, A24, A33).
import type { Leased } from '../workers/pool.js';
import type { Asker } from './ask.js';
import { lineOf } from './landing.js';
import { turnChanged, type Turn } from './room-ledger.js';
import { repoChecks, type Check } from './verify.js';

export type Quiet = {
  /** A turn ended: where it changed a file, the checks run on the checkout as it stands. */
  readonly after: (t: Turn) => void;
  /** A turn began: a run still going reads files the agent is changing, and says nothing when it ends. */
  readonly began: () => void;
  /** The row's word for the checks: '' before any ran, and where the repo has none. */
  readonly word: () => string;
  /** The checks that failed on the last run, by name, '' where none did. */
  readonly failing: () => string;
};

type QuietDeps = {
  /** Whether the turn changed a file: a turn that only talked has nothing to check. */
  readonly changed: (t: Turn) => Promise<boolean>;
  readonly run: () => Promise<readonly Check[]>;
  /** The word changed: the row says it again. */
  readonly told: () => void;
  /** Turn `n`'s checks: `failed` empty where they passed. */
  readonly ran: (n: number, failed: readonly Check[]) => void;
};

const RUNNING = 'checks running';

/** One run at a time that counts: the newest turn's. */
export const quietChecks = (d: QuietDeps): Quiet => {
  let latest = 0;
  let word = '';
  let failing = '';
  const said = (next: string): void => {
    word = next;
    d.told();
  };
  const check = async (t: Turn, mine: number): Promise<void> => {
    if (!(await d.changed(t)) || mine !== latest) return;
    said(RUNNING);
    const checks = await d.run();
    if (mine !== latest) return;
    const failed = checks.filter((c) => !c.ok);
    failing = failed.map((c) => c.name).join(', ');
    said(checks.length === 0 ? '' : failed.length === 0 ? 'checks ✓' : `checks ✗ ${failed.map((c) => c.name).join(' · ')}`);
    d.ran(t.n, failed);
  };
  return {
    after: (t) => {
      latest += 1;
      void check(t, latest);
    },
    began: () => {
      latest += 1;
      if (word === RUNNING) said('');
    },
    word: () => word,
    failing: () => failing,
  };
};

const EVIDENCE_LINES = 12;

type Draft = ReturnType<typeof draftOf>;
const LINE_CHARS = 100;

/** A draft for the agent: the ask, as a line of yours, and what failed and how, as the evidence under it — yours to
 *  send, change or drop. */
export const draftOf = (failed: readonly Check[]): { readonly ask: string; readonly evidence: string } => ({
  ask: `The repo's checks failed after your last turn (${failed.map((c) => c.name).join(', ')}) — fix it so they pass. What they said:`,
  evidence: failed.map((c) => `${c.name}:\n${c.evidence.split('\n').slice(-EVIDENCE_LINES).join('\n')}`).join('\n\n'),
});

export const PUT = 'put the draft in the agent';
const NOT_NOW = 'not now';

/** The key a failed-checks card goes up under: the next run of the room's checks takes it down, pass or fail. It went
 *  up under none, so `withdraw(taskId)` never matched it, and a card for turn 3's failure stood while turn 4 passed
 *  (row 52's lanes, proven in `ask.ts`: withdraw closes a card by its run's task or its turn, never by `taskId`). */
const checksOf = (taskId: string): string => `checks:${taskId}`;

/** The card for turn `n`'s failed checks, and on your word the draft into the room's prompt (`put`, which says how
 *  that went). */
const failedCard = async (o: { readonly asker: Asker; readonly taskId: string; readonly n: number; readonly failed: readonly Check[]; readonly put: (draft: Draft) => Promise<void> }): Promise<void> => {
  const draft = draftOf(o.failed);
  const text = [`#${o.taskId}'s checks failed after turn ${String(o.n)}`, ...o.failed.map((c) => `✗ ${c.name} — ${lineOf(c.evidence, LINE_CHARS)}`), `a draft for its agent, put in its prompt and never sent: ${lineOf(draft.ask, LINE_CHARS)}`].join('\n');
  const answer = await o.asker.ask(text, [PUT, NOT_NOW], { taskId: o.taskId, stopsWithTurn: checksOf(o.taskId), outcomes: { [PUT]: 'the draft goes into the agent’s prompt — you read it and send it', [NOT_NOW]: 'nothing is sent' } });
  if (answer === PUT) await o.put(draft);
};

/** What a run of the checks after turn `n` leaves: the last run's card down, and a card for this one's failures. */
export const checksRan = (r: QuietRoom, n: number, failed: readonly Check[]): void => {
  r.asker.withdraw(r.taskId);
  r.asker.withdraw(checksOf(r.taskId));
  if (failed.length > 0) void failedCard({ asker: r.asker, taskId: r.taskId, n, failed, put: async (draft) => { r.say(await drafted(r, draft)); } });
};

/** What a room's quiet checks reach of it: its task, the card, its lease now — its checkout, its jail, its program —
 *  the commit its branch started at, whether its agent rests at its prompt, and its row. */
export type QuietRoom = {
  readonly taskId: string;
  readonly asker: Asker;
  readonly lease: () => Leased | null;
  readonly base: () => string;
  readonly resting: () => boolean;
  /** Its CLI ended and nothing has opened it again (`rooms.ts closed`). */
  readonly closed: () => boolean;
  /** The row says its line again: its reading, and the checks' word. */
  readonly told: () => void;
  /** One line on the row. */
  readonly say: (line: string) => void;
};

/** A room's quiet checks, and your words into its prompt by the same door as their draft — a when-rule's (task row
 *  87): never sent, never into a closed room or one at work. */
export type RoomQuiet = Quiet & { readonly draft: (words: string) => Promise<string> };

/** A room's quiet checks, wired: its repo's own checks in its jail, a failure carded — a pass puts an old card down —
 *  and the draft put into its prompt on your word. */
export const roomQuiet = (r: QuietRoom): RoomQuiet => ({
  ...quietChecks({
    changed: (t) => {
      const l = r.lease();
      return l === null ? Promise.resolve(false) : turnChanged(l.worktree, t);
    },
    run: () => {
      const l = r.lease();
      return l === null ? Promise.resolve([]) : repoChecks(l.worktree.path, r.base(), l.jail);
    },
    told: r.told,
    ran: (n, failed) => {
      checksRan(r, n, failed);
    },
  }),
  draft: (words) => drafted(r, { ask: words, evidence: '' }),
});

/** The draft into the room's prompt, while its agent rests there — how that went, in words. */
const drafted = async (r: QuietRoom, draft: Draft): Promise<string> => {
  // A closed room has no prompt to put a draft in: typed into a program that is gone it was dropped, and the answer
  // said it was there (the review, 2026-10-01).
  if (r.closed()) return `#${r.taskId}'s CLI is closed — ^A a opens it, then put the draft in`;
  if (!r.resting()) return `#${r.taskId} is at work — no draft is put in while it is`;
  return await r.lease()?.worker.draft?.(draft) === true ? `a draft is in #${r.taskId}'s prompt — ^A a, read it, Enter sends it` : `#${r.taskId}'s CLI takes no paste — no draft was put in`;
};
