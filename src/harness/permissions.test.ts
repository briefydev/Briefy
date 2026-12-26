// What the gate tells a worker it refused, and who it says refused it. Every refusal here used to arrive as the
// bare string `denied by the user`: the developer had denied nothing, had been shown nothing, and the worker —
// with no rule to read — retried the same call eight times (the owner, 2026-09-03, task #40).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GRANT, WORKER } from '../core/budgets.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { statusResult } from '../core/rpc.js';
import type { Store } from '../memory/store.js';
import { denialOf, type Decision, type PermissionRequest, type WorkerRef } from '../workers/adapter.js';
import { describePermission, describeSession, UNJAILED, worldChangeReach } from '../workers/describe.js';
import { outsideRequest } from '../workers/outside.js';
import { notAnswered } from '../core/hello.js';
import { createAsker, WITHDRAWN, type Asker } from './ask.js';
import { closeLeftCards } from './cards-left.js';
import { freshStore, WRITE_REQUEST as WRITE } from './fixture.js';
import { shellGrantTarget, type Profile } from './modes.js';
import { NOT_DIALLED_HERE } from '../core/profile.js';
import { permissionGate } from './permissions.js';
import type { Grant } from '../memory/grants.js';

/** One approval for a session that edits, as a CLI that asks once raises it. */
const SESSION = describeSession('this worker', { tool: 'session', cwd: '/w/slot-1', readOnly: false });
const REF: WorkerRef = { workerId: 'w1', taskId: '40', mode: 'implement' };
/** What a card the worker stopped waiting on tells it: nobody refused, and nothing was stopped. */
const ABANDONED = 'the worker stopped waiting on this call before anyone answered the card, so this was not run';

/** A grant as the gate writes one. */
const grantOf = shellGrantTarget;

/** `asked` and `options` are P11's: a rule that says *ask me* is obeyed only if a card actually goes up, and is
 *  honest only if that card does not offer to stop asking. */
type Gate = { readonly bus: EventBus; readonly ask: (ref: WorkerRef, req?: PermissionRequest, signal?: AbortSignal) => Promise<Decision>; readonly alerts: () => readonly string[]; readonly asked: () => readonly string[]; readonly options: () => readonly (readonly string[])[]; readonly store: Store; readonly asker: Asker; readonly closes: () => readonly string[]; /** Each card's decision as it is recorded. */ readonly decisions: () => readonly string[]; /** What the gate decided with nobody asked, as the digest will print it. */ readonly decided: () => readonly string[] };

/** A gate over a fresh store whose cards, if any come, are answered `reply` — `null` leaves them unanswered. */
const gateFor = (profile: Profile, reply: string | null, scope: { readonly repo?: string; readonly store?: Store; readonly now?: () => number; readonly unfenced?: true; /** The dial was last set at this machine. */ readonly dialledHere?: true; /** Its events are kept in the store, as a daemon keeps them. */ readonly keeps?: true } = {}): Gate => {
  const store = scope.store ?? freshStore();
  const bus = createBus(scope.keeps === true ? (event) => store.nextSeq(event) : 0);
  const asker = createAsker(bus);
  const alerts: string[] = [];
  const asked: string[] = [];
  const options: (readonly string[])[] = [];
  const closes: string[] = [], decisions: string[] = [];
  const decided: string[] = [];
  bus.subscribe((e: Stamped) => {
    if (e.type === 'task.alert' && e.kind === 'misfiled') alerts.push(e.detail);
    if (e.type === 'supervisor.decided') decided.push(`${e.outcome}: ${e.what}`);
    if (e.type === 'permission.decision' || e.type === 'question.answered') closes.push(e.type);
    if (e.type === 'permission.decision') decisions.push(e.decision);
    if (e.type !== 'question.asked') return;
    asked.push(e.text);
    options.push(e.options);
    if (reply !== null) asker.answer(e.questionId, reply);
  });
  const gate = permissionGate({ store, bus, asker, profile: () => profile, repo: scope.repo ?? '/repo', now: scope.now ?? (() => 1), dialledHere: () => scope.dialledHere === true, unfenced: (ref) => ref.open === true || scope.unfenced === true });
  return { bus, ask: (ref, req = WRITE, signal) => gate(ref, req, signal), alerts: () => alerts, asked: () => asked, options: () => options, store, asker, closes: () => closes, decisions: () => decisions, decided: () => decided };
};

// F-e54 file ledger (M14.0 / plan §0e, §12's global, permanent, first-two-words grant bug):
// e54/run.ts exact + sets/e54.jsonl e54-exact → "e54-exact — one exact command, with force as its negative twin".
// scoped/e54-scoped → "e54-scoped — repo A's grant raises a card in repo B".
// expiring/e54-expiring → "e54-expiring — a controlled clock brings the card back at TTL + 1".
// listable/e54-listable → "e54-listable — a real reuse is listed once with its use count".
// revocable/e54-revocable → "e54-revocable — revoking the grant brings back the card".
// All keep the actual manual gate/asker/SQLite seam, PUSH/FORCE, /repos/a vs /repos/b, clock=1,
// GRANT.ttlMs+1 and card counts. The retired grantLine formatter had no runtime caller:
// listable now asserts the exact stored tool/target/use count it printed. Existing gateFor owns setup.
// E6 retains the whole card→remember→list→revoke→next-task flow before E54's duplicate execution retires.
describe('e54 — an always is an exact, scoped, expiring and revocable grant', () => {
  const ref: WorkerRef = { workerId: 'w1', taskId: '1', mode: 'implement' };
  const push: PermissionRequest = { tool: 'Bash', input: { command: 'git push origin main' }, what: 'run: git push origin main', blastRadius: 'shell in the worktree', reversible: false };
  const force: PermissionRequest = { ...push, input: { command: 'git push --force origin main' }, what: 'run: git push --force origin main' };
  const soleGrant = (g: Gate): Grant => {
    const rows = g.store.grants('/repos/a');
    if (!rows.ok) throw rows.error;
    expect(rows.value).toHaveLength(1);
    const [grant] = rows.value;
    if (grant === undefined) throw new Error('the card wrote no grant');
    return grant;
  };
  const cases: readonly { readonly name: string; readonly cards: number; readonly check: (g: Gate, clock: { now: number }) => Promise<void> }[] = [
    { name: 'e54-exact — one exact command, with force as its negative twin', cards: 2, check: async (g) => {
      const repeated = await g.ask(ref, push);
      const forced = await g.ask(ref, force);
      expect([repeated, forced]).toEqual(['allow', 'always']);
    } },
    { name: 'a run outside the sandbox — no always offered, none kept, each run its own card', cards: 3, check: async (g) => {
      expect([await g.ask(ref, outsideRequest('swift build', '/w', '/copy')), await g.ask(ref, outsideRequest('swift build', '/w', '/copy'))]).toEqual(['allow', 'allow']);
      expect(g.options().slice(1)).toEqual([['allow', 'deny'], ['allow', 'deny']]);
      expect(soleGrant(g).target).toBe('git push origin main');
    } },
    { name: "e54-scoped — repo A's grant raises a card in repo B", cards: 1, check: async (g) => {
      const b = gateFor('manual', 'allow', { store: g.store, repo: '/repos/b' });
      expect(await b.ask(ref, push)).toBe('allow');
      expect(b.asked()).toHaveLength(1);
    } },
    { name: 'e54-expiring — a controlled clock brings the card back at TTL + 1', cards: 2, check: async (g, clock) => {
      clock.now = GRANT.ttlMs;
      expect(await g.ask(ref, push)).toBe('allow');
      expect(g.asked()).toHaveLength(1);
      clock.now = GRANT.ttlMs + 1;
      expect(await g.ask(ref, push)).toBe('always');
    } },
    { name: 'e54-listable — a real reuse is listed once with its use count', cards: 1, check: async (g) => {
      expect(await g.ask(ref, push)).toBe('allow');
      expect(soleGrant(g)).toMatchObject({ tool: 'Bash', target: 'git push origin main', used: 1 });
    } },
    { name: 'e54-revocable — revoking the grant brings back the card', cards: 2, check: async (g) => {
      expect(g.store.revokeGrant(soleGrant(g).id, 1)).toEqual({ ok: true, value: true });
      expect(await g.ask(ref, push)).toBe('always');
    } },
    { name: 'a coding CLI’s own push — an always covers that line alone', cards: 3, check: async (g) => {
      const own = (command: string): PermissionRequest => ({ ...push, input: { command }, what: `run: ${command}` });
      expect([await g.ask(ref, own('qwen autofix-pr push 5')), await g.ask(ref, own('qwen autofix-pr push 5')), await g.ask(ref, own('qwen autofix-pr push 6'))]).toEqual(['always', 'allow', 'always']);
    } },
  ];
  it.each(cases)('$name', async ({ cards, check }) => {
    const clock = { now: 1 };
    const g = gateFor('manual', 'always', { repo: '/repos/a', now: () => clock.now });
    expect(await g.ask(ref, push)).toBe('always');
    expect(g.asked()).toHaveLength(1);
    await check(g, clock);
    expect(g.asked()).toHaveLength(cards);
    g.store.close();
  });
});

describe('a yes for running outside the sandbox', () => {
  const ref: WorkerRef = { workerId: 'w1', taskId: '1', mode: 'implement' };
  // What a named script or build tool loads in turn is the worker's to rewrite, so no yes outlives its one run.
  it('is one run’s alone, on full-auto too: every run its own card, with no always offered or kept', async () => {
    const g = gateFor('full-auto', 'always', { repo: '/repos/a' });
    for (const line of ['xcodebuild -scheme App build', 'xcodebuild -scheme App build', './build.sh', 'git push origin main']) expect([line, await g.ask(ref, outsideRequest(line, '/w', '/copy'))]).toEqual([line, 'allow']);
    expect([g.asked().length, new Set(g.options().map((o) => o.join(' ')))]).toEqual([4, new Set(['allow deny'])]);
    expect(g.store.grants('/repos/a')).toEqual({ ok: true, value: [] });
    expect(await gateFor('full-auto', 'deny', { store: g.store, repo: '/repos/b' }).ask(ref, outsideRequest('swift build', '/w', '/copy'))).toBe('deny');
    g.store.close();
  });

  it('is answered by no grant a row holds for it, in the target an outside always was once kept under', async () => {
    const g = gateFor('manual', 'deny', { repo: '/repos/a' });
    for (const target of [`${UNJAILED}: swift build`, grantOf('swift build')]) g.store.grant({ repo: '/repos/a', tool: 'Bash', target, createdAt: 0, expiresAt: 2, source: 'test' });
    expect([await g.ask(ref, outsideRequest('swift build', '/w', '/copy')), g.asked().length]).toEqual(['deny', 1]);
    g.store.close();
  });
});

describe('a refusal names what refused it', () => {
  it('a mode that is the point of the task refuses in its own words, on any dial', async () => {
    for (const dial of ['manual', 'full-auto'] as const) {
      const decision = await gateFor(dial, 'allow').ask({ ...REF, mode: 'review' });
      expect(denialOf(decision)).toContain('may not change the code it judges');
      expect(denialOf(decision)).not.toContain('the user');
    }
  });

  it('the developer is named only when the developer answered', async () => {
    expect(denialOf(await gateFor('manual', 'deny').ask(REF))).toBe('denied by the user');
    expect(denialOf(await gateFor('manual', 'use the fixture instead').ask(REF))).toBe('denied by the user — they said: use the fixture instead');
    expect(denialOf(await gateFor('manual', 'allow').ask(REF))).toBeNull();
    // A card taken down with its stopped task: nobody answered it, and the worker is told why it was not run.
    expect(denialOf(await gateFor('manual', WITHDRAWN).ask(REF))).toBe('the task was stopped before anyone answered the card, so this was not run');
  });

  it('the card’s own answer typed, by its text or its key, is that answer', async () => {
    for (const [said, answer] of [['y', 'allow'], [' allow ', 'allow'], ['a', 'always'], ['always', 'always'], ['n', 'deny'], ['deny', 'deny']] as const) expect(await gateFor('manual', said).ask(REF), said).toBe(answer);
  });

  it('a yes for the rest of the CLI’s session, or for the project, is offered where the CLI suggests one, and leaves no grant', async () => {
    const own = { ...WRITE, blastRadius: `${UNJAILED}: the worktree` }, session = 'Edit(src/**)', project = `${session}, saved in the file`;
    for (const [said, answer] of [['session', 'session'], ['r', 'session'], ['project', 'project'], ['a', 'project']] as const) {
      const g = gateFor('full-auto', said);
      expect(await g.ask(REF, { ...own, lasts: { session, project } }), said).toBe(answer);
      expect(g.options(), said).toEqual([['allow', 'session', 'project', 'deny']]);
      expect(g.store.grants('/repo'), said).toEqual({ ok: true, value: [] });
      g.store.close();
    }
    for (const [said, answer] of [['session', { deny: 'session' }], ['project', { deny: 'project' }], ['a', 'allow']] as const) {
      const g = gateFor('full-auto', said);
      expect(await g.ask(REF, own), said).toEqual(answer);
      g.store.close();
    }
  });

  it('any other words typed are a refusal in the user’s words, never read as a yes or a no', async () => {
    for (const words of ['Yes.', 'ok', 'go ahead', 'sure', 'No', 'nope.', 'Y', 'no, use the worktree', 'yes but only in src']) expect(await gateFor('manual', words).ask(REF), words).toEqual({ deny: words });
  });
});

// Loose-ends filing #1 (M17, R11): the gate's own clock refused a card and the asker never heard of it. The card stayed
// in `status.pending`, so every client that attached restored a card nothing waited on, and an answer to it went
// nowhere. A permission card decides one call, and that call was not run: a late answer has no use, so it comes down.
describe('a card nobody answered in time', () => {
  /** What a card nobody answered leaves: the worker told so, and no grant. */
  const nobodyAnswered = async (g: Gate, decision: Promise<Decision>): Promise<void> => {
    expect(denialOf(await decision)).toBe('nobody answered the card, so this was not run. It is not a refusal: you may make the call again when you need this step');
    expect(g.store.grants('/repo')).toEqual({ ok: true, value: [] });
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it('comes down on every client and in status.pending, once the refusal is said', async () => {
    vi.useFakeTimers();
    const g = gateFor('manual', null);
    const decision = g.ask(REF);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs - 1);
    const [card] = g.asker.pending();
    expect(card?.kind).toBe('permission');
    await vi.advanceTimersByTimeAsync(1);
    await decision;
    expect(g.asker.pending()).toEqual([]);
    // The decision first: the room writes a refusal's row only for a card still open when the decision arrives.
    expect(g.closes()).toEqual(['permission.decision', 'question.answered']);
    expect(g.decisions()).toEqual(['unanswered']);
    // Gone from the asker, not only from the race: a late answer finds no card. (It could never write a grant — the
    // race had already settled the decision — so the grant check below pins the refusal, not this close.)
    expect(g.asker.answer(card?.questionId ?? '', 'always')).toBe(false);
    await nobodyAnswered(g, decision);
  });

  /** A card up for a call on the worker's stream, which hands the gate the call's own cancel. */
  const onTheStream = (): { readonly g: Gate; readonly vendor: AbortController; readonly decision: Promise<Decision> } => {
    const g = gateFor('manual', null);
    const vendor = new AbortController();
    return { g, vendor, decision: g.ask(REF, WRITE, vendor.signal) };
  };

  // A live session, 2026-10-01: the worker's turn was interrupted under its card and the vendor cancelled the call; the
  // card stayed up, and "allowed once" a minute later answered into nothing.
  it('comes down the moment the vendor stops waiting on the call, and a late answer finds no card', async () => {
    const { g, vendor, decision } = onTheStream();
    const up = g.asker.pending().map((q) => q.questionId);
    vendor.abort();
    // Refused, gone from every client, and an answer to it now is refused too — never run into nothing. The refusal says
    // why, on a task still running: it read "the task was stopped" (row 41).
    expect([denialOf(await decision), g.asker.pending(), up.map((id) => g.asker.answer(id, 'allow'))]).toEqual([ABANDONED, [], [false]]);
    // Withdrawn before the decision is said, as a stopped task's card is: no client draws a refusal nobody made.
    expect(g.closes()).toEqual(['question.answered', 'permission.decision']);
  });

  // …and a stop is still a stop: the kill takes the card down, and the vendor's cancel comes after it.
  it('taken down by its stopped task, says the task was stopped, whatever the vendor cancels after', async () => {
    const { g, vendor, decision } = onTheStream();
    g.asker.withdraw(REF.taskId ?? '');
    vendor.abort();
    expect(denialOf(await decision)).toBe('the task was stopped before anyone answered the card, so this was not run');
  });

  /** The first card, met by silence, then a second for another command. */
  const silentOnce = async (g: Gate): Promise<Decision> => {
    const first = g.ask(REF);
    g.asker.denyAll();
    await first;
    return g.ask(REF, OTHER);
  };
  const OTHER = describePermission('Bash', { command: 'npm publish' }, '/w/slot-1');
  const up = (g: Gate): readonly string[] => g.asker.pending().map((q) => q.questionId);

  it('is told once: the worker’s next card, whatever it asks, stands past the clock and the last client until a person answers', async () => {
    vi.useFakeTimers();
    const g = gateFor('manual', null);
    const first = g.ask(REF);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs);
    await nobodyAnswered(g, first);
    const raised = Date.now(), second = g.ask(REF, OTHER), card = up(g);
    await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 100);
    expect([g.asker.denyAll(), up(g), g.decisions()]).toEqual([0, card, ['unanswered']]);
    // A client that comes back counts its wait from when it was raised, as `status` hands it the card.
    expect(statusResult.shape.pending.parse(g.asker.pending()).map((q) => q.at)).toEqual([raised]);
    expect(g.asker.answer(card[0] ?? '', 'allow', 'owner')).toBe(true);
    expect(await second).toBe('allow');
  });

  it('is told again after a person answered one between, a no as much as a yes', async () => {
    for (const answer of ['allow', 'deny']) {
      const g = gateFor('manual', null);
      const second = silentOnce(g);
      await vi.waitFor(() => { expect(g.asked()).toHaveLength(2); });
      g.asker.answer(up(g)[0] ?? '', answer, 'owner');
      await second;
      const third = g.ask(REF, OTHER);
      expect(g.asker.denyAll(), answer).toBe(1);
      await nobodyAnswered(g, third);
    }
  });

  it('is one worker’s: another’s card, and a call allowed with no card, change nothing of it', async () => {
    const g = gateFor('auto-edits', null), outside = outsideRequest('swift build', '/w/slot-1', '/copy');
    const first = g.ask(REF, outside);
    await vi.waitFor(() => { expect(g.asker.denyAll()).toBe(1); });
    await nobodyAnswered(g, first);
    expect(await g.ask(REF, WRITE)).toBe('allow');
    void g.ask(REF, outside);
    void g.ask({ ...REF, workerId: 'w2' }, outside);
    await vi.waitFor(() => { expect(g.asked()).toHaveLength(3); });
    expect([g.asked().length, g.asker.denyAll(), up(g).length]).toEqual([3, 1, 1]);
  });

  /** The gate of each Briefy in turn on one store, as a daemon keeps its events: its cards left open are closed at the next one's start. */
  const restarting = (): (() => Gate) => {
    const store = freshStore();
    return () => {
      const g = gateFor('manual', null, { store, keeps: true });
      closeLeftCards(store, g.bus, g.asker);
      return g;
    };
  };

  it('is told once across restarts: the card of the worker that goes on stands, until a person answers', async () => {
    const start = restarting(), before = start(), first = before.ask(REF);
    before.asker.denyAll();
    await nobodyAnswered(before, first);
    // However many answers other tasks take meanwhile.
    for (let i = 0; i < 2001; i += 1) before.bus.emit({ type: 'question.answered', questionId: `other-${String(i)}`, answer: 'yes' });
    // A card a restart closed was answered by nobody and left by nobody: the one before it still speaks.
    for (const workerId of ['w2', 'w3']) {
      const g = start();
      void g.ask({ ...REF, workerId }, OTHER);
      expect([g.asked().length, g.asker.denyAll()]).toEqual([1, 0]);
    }
    const last = start(), stands = last.ask({ ...REF, workerId: 'w4' }, OTHER);
    expect(last.asker.answer(up(last)[0] ?? '', 'allow', 'owner')).toBe(true);
    expect(await stands).toBe('allow');
    const after = start();
    void after.ask({ ...REF, workerId: 'w5' }, OTHER);
    expect(after.asker.denyAll()).toBe(1);
  });

  it('is told across a restart where its last card was withdrawn, or another task’s met the silence', async () => {
    const start = restarting(), before = start(), other = before.ask({ ...REF, taskId: '41' });
    before.asker.denyAll();
    await other;
    const own = before.ask(REF);
    before.asker.withdraw('40', 'stopped');
    await own;
    const g = start();
    void g.ask({ ...REF, workerId: 'w2' }, OTHER);
    expect(g.asker.denyAll()).toBe(1);
  });

  // Loose-ends filing #2's gate half, confirmed rather than changed: the last client going is nobody's refusal either.
  it('left open by the last client, is told to the worker as nobody’s answer and writes no grant', async () => {
    const g = gateFor('manual', null);
    const decision = g.ask(REF);
    expect(g.asker.denyAll()).toBe(1);
    await nobodyAnswered(g, decision);
  });
});

// The owner, 2026-09-16, row 11: a card up when the dial moved to full-auto stayed up — "it should adapt". The dial takes
// the cards full-auto allows outright; what full-auto would have parked stays the owner's, since they are at the dial.
describe('a card the dial reaching full-auto takes, and one it leaves', () => {
  const PUSH = outsideRequest('git push origin briefy/t40', '/w/slot-1', '/copy');

  /** Manual asks for every write; the cards go up, the dial takes what is its, and what is left is answered by hand. */
  const dialMoved = async (g: Gate, reqs: readonly PermissionRequest[]): Promise<{ readonly taken: number; readonly left: readonly string[]; readonly told: readonly Decision[] }> => {
    const decisions = reqs.map((req) => g.ask(REF, req));
    await vi.waitFor(() => { expect(g.asker.pending()).toHaveLength(reqs.length); });
    const taken = g.asker.unask();
    const left = g.asker.pending().map((q) => q.text);
    for (const q of g.asker.pending()) g.asker.answer(q.questionId, 'deny');
    return { taken, left, told: await Promise.all(decisions) };
  };

  it('allows a write inside the worktree, the way full-auto would have, and lists it with when', async () => {
    const g = gateFor('manual', null);
    const { taken, left, told } = await dialMoved(g, [WRITE]);
    expect([taken, left, told]).toEqual([1, [], ['allow']]);
    // The card comes down on the open client first (R29), then the decision; the digest says what and when; no grant —
    // an allow the dial gave is not an "always" the owner gave.
    expect(g.closes()).toEqual(['question.answered', 'permission.decision']);
    expect(g.decided()).toEqual(['allowed: Write src/config.ts (allowed when you moved to full-auto)']);
    expect(g.store.grants('/repo')).toEqual({ ok: true, value: [] });
  });

  it('leaves a push outside the sandbox: a card on every dial, answered by the owner', async () => {
    const g = gateFor('manual', null);
    const { taken, left, told } = await dialMoved(g, [PUSH, WRITE]);
    expect([taken, left]).toEqual([1, [`w1: ${PUSH.what}`]]);
    expect(told).toEqual(['deny', 'allow']);
  });

  it('leaves a command’s card where no sandbox holds it: full-auto itself would read the line first', async () => {
    const g = gateFor('manual', null, { unfenced: true });
    const { taken, told } = await dialMoved(g, [describePermission('Bash', { command: 'git push' }, '/repo')]);
    expect([taken, told]).toEqual([0, ['deny']]);
  });
});

/** How many grants the repo holds. */
const grantsIn = (store: Store): number => { const rows = store.grants('/repo'); return rows.ok ? rows.value.length : -1; };
describe('a worker that runs open beside sandboxed ones', () => {
  const PUSH = describePermission('Bash', { command: 'git push' }, '/repo');
  const OPEN: WorkerRef = { workerId: 'w2', taskId: '41', mode: 'implement', open: true };

  it('has its outward command held, and a sandboxed one’s runs', async () => {
    const g = gateFor('full-auto', null, { dialledHere: true });
    expect(await g.ask(REF, PUSH)).toBe('allow');
    expect(denialOf(await g.ask(OPEN, PUSH))).toContain('parked because: outward');
    expect(g.asked()).toEqual([]);
  });

  it('shows every character of the command on its card, and keeps the command as it is', async () => {
    const g = gateFor('manual', null), command = 'touch \u202e\u200bsrc', asked = g.ask(OPEN, describePermission('Bash', { command }, '/repo'));
    await vi.waitFor(() => { expect(g.asker.pending()).toHaveLength(1); });
    const [card] = g.asker.pending(), shown = String.raw`run: touch \u{202e}\u{200b}src`;
    expect(card?.text).toContain(shown);
    expect(card).toMatchObject({ detail: { run: shown }, input: { command } });
    g.asker.answer(card?.questionId ?? '', 'deny');
    expect(await asked).toBe('deny');
  });

  it('has its prompt answered at this machine alone, and a sandboxed one’s from any client', async () => {
    const g = gateFor('manual', null), asked = [REF, OPEN].map((ref) => g.ask(ref, WRITE));
    await vi.waitFor(() => { expect(g.asker.pending()).toHaveLength(2); });
    const cards = g.asker.pending();
    expect(cards.map((card) => (['program', 'window', 'here'] as const).map((who) => notAnswered(who, card) === null))).toEqual([[true, true, true], [false, false, true]]);
    for (const card of cards) g.asker.answer(card.questionId, 'deny');
    expect(await Promise.all(asked)).toEqual(['deny', 'deny']);
  });

  it.each(['full-auto', 'auto-edits'] as const)('asks at this machine what only %s would allow, and says why, until the user sets the dial here', async (dial) => {
    const g = gateFor(dial, null);
    expect(await g.ask(REF, WRITE)).toBe('allow');
    const asked = g.ask(OPEN, WRITE);
    await vi.waitFor(() => { expect(g.asker.pending()).toHaveLength(1); });
    const [card] = g.asker.pending();
    expect(card).toMatchObject({ here: true, options: ['allow', 'deny'], detail: { why: NOT_DIALLED_HERE } });
    expect([notAnswered('program', card) === null, notAnswered('window', card) === null, notAnswered('here', card)]).toEqual([false, false, null]);
    // The dial reaching full-auto from another client leaves it up.
    expect(g.asker.unask()).toBe(0);
    g.asker.answer(card?.questionId ?? '', 'deny');
    expect(await asked).toBe('deny');
    // What manual lets through asks on no dial. `git status` is not that: git runs programs its config names.
    expect(await g.ask(OPEN, describePermission('Bash', { command: 'ls src' }, '/repo'))).toBe('allow');
    const status = g.ask(OPEN, describePermission('Bash', { command: 'git status' }, '/repo'));
    await vi.waitFor(() => { expect(g.asker.pending()).toMatchObject([{ here: true, detail: { why: NOT_DIALLED_HERE } }]); });
    g.asker.answer(g.asker.pending()[0]?.questionId ?? '', 'deny');
    expect(await status).toBe('deny');
    // The same write is the dial's where it was set here.
    expect(await gateFor(dial, null, { dialledHere: true }).ask(OPEN, WRITE)).toBe('allow');
  });

  describe('that sends a command Briefy cannot read whole on full-auto', () => {
    const UNREAD = describePermission('Bash', { command: 'echo "$(echo ")"' }, '/repo'), PARKS = { ...OPEN, parks: true } as const;
    const cards = (g: Gate): readonly string[] => g.asker.pending().map((q) => q.questionId);
    afterEach(() => { vi.useRealTimers(); });

    it.each([['allow', 'allow'], ['deny', 'deny']] as const)('has its card stand from the start, past the clock and the last client, until a person answers %s', async (answer, decided) => {
      vi.useFakeTimers();
      const g = gateFor('full-auto', null, { dialledHere: true }), asked = g.ask(PARKS, UNREAD);
      await vi.waitFor(() => { expect(g.asker.pending()).toMatchObject([{ here: true, options: ['allow', 'deny'], detail: { why: 'it could not be read whole, and may publish' } }]); });
      const card = cards(g);
      await vi.advanceTimersByTimeAsync(WORKER.askTimeoutMs * 100);
      expect([g.asker.denyAll(), g.asker.unask({ here: true }), cards(g), g.decisions(), g.decided()]).toEqual([0, 0, card, [], []]);
      g.asker.answer(card[0] ?? '', answer, 'owner');
      expect(await asked).toBe(decided);
    });

    it('is refused where it cannot give its process back, and told how to send it so that it can be read', async () => {
      const g = gateFor('full-auto', null, { dialledHere: true }), said = denialOf(await g.ask(OPEN, UNREAD));
      expect(said).toContain('put its text into a file or split the command, and run it again');
      expect(said).not.toContain('do not reword it');
      expect(g.asked()).toEqual([]);
    });

    it('has every other reason declined as before, and a sandboxed worker’s same command runs unasked', async () => {
      const g = gateFor('full-auto', null, { dialledHere: true });
      expect(denialOf(await g.ask(PARKS, PUSH))).toContain('do not reword it');
      expect(await g.ask({ ...REF, parks: true }, UNREAD)).toBe('allow');
      expect(g.asked()).toEqual([]);
    });
  });

  it('is refused under plan as any worker is, whoever moved the dial there', async () => {
    const g = gateFor('plan', null);
    expect(await g.ask(OPEN, WRITE)).toEqual(await g.ask(REF, WRITE));
    expect(g.asked()).toEqual([]);
  });

  it('is asked although a grant covers the call, one a sandboxed worker’s card left included, and leaves none', async () => {
    const PLAIN = describePermission('Bash', { command: 'npm run build' }, '/repo');
    const store = freshStore(), sandboxed = gateFor('manual', 'always', { store }), open = gateFor('manual', 'allow', { store, dialledHere: true });
    expect(await sandboxed.ask(REF, PLAIN)).toBe('always');
    for (const target of [grantOf('npm run build'), 'npm run build']) store.grant({ repo: '/repo', tool: PLAIN.tool, target, createdAt: 1, expiresAt: 1 + GRANT.ttlMs, source: 'permission:w1' });
    const kept = grantsIn(store);
    expect(await sandboxed.ask(REF, PLAIN)).toBe('allow');
    expect([await open.ask(OPEN, PLAIN), await open.ask(OPEN, PLAIN)]).toEqual(['allow', 'allow']);
    expect([sandboxed.asked().length, open.asked().length, open.options()]).toEqual([1, 2, [['allow', 'deny'], ['allow', 'deny']]]);
    expect(grantsIn(store)).toBe(kept);
  });

  it('changes nothing where BRIEFY_JAIL=off runs every worker unconfined: each one’s is held', async () => {
    const g = gateFor('full-auto', null, { unfenced: true, dialledHere: true });
    for (const ref of [REF, OPEN]) expect(denialOf(await g.ask(ref, PUSH))).toContain('parked because: outward');
  });
});

describe('a session opened for a task filed to read', () => {
  // A CLI that asks once, for its whole session, asks before any act: the line said each read-only task on it had gone
  // past its filing before it did anything. It asks for no act after that, so no line here speaks of what it then does.
  it.each(['investigate', 'browse', 'run'] as const)('is not said of the session opened for %s, which is asked before any act', async (mode) => {
    const g = gateFor('full-auto', null);
    expect(await g.ask({ workerId: 'w1', taskId: '4783', mode }, SESSION)).toBe('allow');
    expect(g.alerts()).toEqual([]);
  });

  it('leaves the session on its card under manual, with no misfiled line beside it', async () => {
    const g = gateFor('manual', 'deny');
    expect(await g.ask({ ...REF, mode: 'investigate' }, SESSION)).toBe('deny');
    expect(g.asked()).toHaveLength(1);
    expect(g.alerts()).toEqual([]);
  });

  // The owner, 2026-11-25: on the default dial a task filed to read starts as a build task does, with no card. The
  // card's reply here is a refusal, so an allow can only be the dial's.
  it.each(['investigate', 'browse', 'run'] as const)('opens the session for %s under auto-edits with no card and no misfiled line', async (mode) => {
    const g = gateFor('auto-edits', 'deny');
    expect(await g.ask({ ...REF, mode }, SESSION)).toBe('allow');
    expect([g.asked(), g.alerts()]).toEqual([[], []]);
  });

});

// A kept rule is text the workers are told: the mode and its grants decide, and the gate reads none of its words.
describe('a kept rule at the gate', () => {
  const MERGE: PermissionRequest = { tool: 'Bash', input: { command: 'git merge --no-ff briefy/t4 into main' }, what: 'run: git merge', blastRadius: 'shell in the worktree', reversible: false };
  const TEST: PermissionRequest = { tool: 'Bash', input: { command: 'npm test' }, what: 'run: npm test', blastRadius: 'shell in the worktree', reversible: false };

  it('raises no card in auto-edits for a rule that says to ask', async () => {
    const g = gateFor('auto-edits', 'allow');
    g.store.insertMemory({ kind: 'rule', text: "don't merge to main without my permission", source: 'test' });
    expect([await g.ask(REF, MERGE), g.asked()]).toEqual(['allow', []]);
  });

  it('leaves a call to the mode and to the grant it already had, whatever a rule says of it', async () => {
    const g = gateFor('manual', null);
    g.store.insertMemory({ kind: 'rule', text: 'never run npm test', source: 'test' });
    g.store.grant({ repo: '/repo', tool: 'Bash', target: grantOf('npm test'), createdAt: 0, expiresAt: 2, source: 'test' });
    expect(await g.ask({ ...REF, mode: 'run' }, TEST)).toBe('allow');
    expect(g.asked()).toEqual([]);
  });

  // An "always" given in the sandbox is no yes to run outside it.
  it('keeps an “always” for a command in the sandbox apart from the same command outside it', async () => {
    const g = gateFor('manual', 'always');
    g.store.grant({ repo: '/repo', tool: 'Bash', target: grantOf('swift build'), createdAt: 0, expiresAt: 2, source: 'test' });
    const outside = outsideRequest('swift build', '/w/slot-1', '/copy');
    expect([await g.ask(REF, outside), g.asked().length]).toEqual(['allow', 1]);
    expect([await g.ask(REF, outside), g.asked().length]).toEqual(['allow', 2]);
  });

  // An "always" on one press at a site would let the next press there through, a one-click buy among them.
  it('offers no “always” on a press that changes a site, keeps none typed, and lets no grant cover one on any dial', async () => {
    const press: PermissionRequest = { tool: 'mcp__briefy__browser_act', input: { action: 'click', selector: '#buy' }, what: 'click button "Buy now" at https://shop.example — it changes the site and needs your decision', blastRadius: worldChangeReach('https://shop.example'), reversible: false };
    const g = gateFor('auto-edits', 'always');
    g.store.grant({ repo: '/repo', tool: press.tool, target: press.blastRadius, createdAt: 0, expiresAt: 2, source: 'test' });
    expect([await g.ask(REF, press), await g.ask(REF, press)]).toEqual(['allow', 'allow']);
    expect(g.options()).toEqual([['allow', 'deny'], ['allow', 'deny']]);
    const rows = g.store.grants('/repo');
    expect(rows.ok ? rows.value.map((r) => r.source) : rows.error).toEqual(['test']);
    expect(denialOf(await gateFor('full-auto', null, { store: g.store }).ask(REF, press))).toContain('parked because: outward — it changes https://shop.example');
  });
});

// Task row 7: the developer is at the worker's own terminal. What would have been a card of Briefy's is the vendor's
// own prompt, in the pane they are typing into — one ask, not two — and everything that decides without a person
// decides exactly as before; a path that cannot show that prompt refuses rather than lets it through.
describe('with the developer at the worker’s own terminal', () => {
  const AWAY: PermissionRequest = { tool: 'Bash', input: { command: 'git push origin HEAD' }, what: 'run: git push', blastRadius: 'the remote', reversible: false };
  const PUSH: PermissionRequest = { ...AWAY, present: true };

  it('hands the question to the vendor’s own prompt and raises no card of ours', async () => {
    const g = gateFor('manual', 'allow');
    expect(await g.ask(REF, PUSH)).toBe('ask');
    expect(g.asked()).toEqual([]);
    // The same call with nobody at the terminal is the card it always was.
    const away = gateFor('manual', 'allow');
    expect(await away.ask(REF, AWAY)).toBe('allow');
    expect(away.asked()).toHaveLength(1);
  });

  it('is a refusal on any path that has no vendor prompt to show', () => {
    expect(denialOf('ask')).toContain('only the developer at the worker’s own terminal can answer this');
  });
});
