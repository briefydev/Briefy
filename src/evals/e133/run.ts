// E133 — **the one card that covers a worker's whole session** (T61), on real spawns and the real gate.
//
// The drive, 2026-09-21: *"… may edit files and run commands for the whole session — files and shell in the
// worktree · irreversible"* was answered three times in thirty minutes under `auto-edits` — on the build, on the
// review (worded *"read-only shell · irreversible"*, a sentence that contradicts itself twice), and again on a
// folder briefy had never seen. "Yes, and remember this" was keyed on the repo, so the third folder asked again.
// The other family asked nothing at all, because its every call is carded where it happens.
//
// The worktree *is* the sandbox. Asking leave to write inside it contradicts both the dial and the jail, so:
//   1. two real workers in two real repos under `auto-edits` raise **no card at all**
//   2. what the dial granted is **said** once per session, where the room draws what briefy decided for you
//   3. below the dial it is asked **once per machine**, keyed on the reach and not on the checkout
//   4. a session that may only look is **read-only and undoable** in its own words
//   5. and nothing else moved: a task filed to read is granted the same session on the dial (the owner, 2026-11-25)
//      and still asked once below it, and an ordinary "always" is still one repo's
//
// The vendor's own process is never reached: the send is aborted before its first byte, which is enough — the
// gate is asked ahead of it. So this needs no login, and runs in CI.
import type { Mode } from '../../core/intent.js';
import { machineGate, type Card, type Machine } from '../../harness/gate-fixture.js';
import type { Decision, PermissionRequest, SpawnOptions } from '../../workers/adapter.js';
import { codexAdapterFor, codexApproval } from '../../workers/codex.js';
import { rawSpawn, tempRepo } from '../../workers/fixture.js';
import { vendorHomeFor } from '../../workers/vendor-home.js';
import { caseGroup, held, OK_COLUMN, runEval, type Checks } from '../kit.js';

/** **The card the adapter really raises**, read off the adapter and never transcribed here: the tool the
 *  zero-cards claim is counted on, and the sentence the boot line has to carry whole. A copy of those words in
 *  this file would go on passing the day the adapter stopped saying them. */
const CARD = codexApproval({ cwd: '/w', mode: 'implement' });
const TOOL = CARD.tool;
/** Two repos, two workers — the shape of the drive's complaint, and the count every case here reads back. */
const BOTH = 2;
/** An ordinary card, for the cases that ask what did *not* change. */
const WRITE: PermissionRequest = { tool: 'Write', input: { file_path: 'src/a.ts' }, what: 'Write src/a.ts', blastRadius: 'one file in the worktree', reversible: true };

type Stand = {
  /** One real worker, spawned by the real adapter in `repo` and driven one send — which the gate answers first.
   *  Gives back what the gate decided. */
  readonly spawn: (repo: string, workerId: string, mode: Mode) => Promise<string>;
  /** One ordinary card at the same gate, for the cases that ask what did *not* change. */
  readonly ask: (repo: string) => Promise<Decision>;
  readonly cards: () => readonly Card[];
  readonly sessionCards: () => readonly Card[];
  readonly granted: () => readonly string[];
  readonly store: Machine['store'];
};

type Dial = 'manual' | 'auto-edits' | 'full-auto';

/** The machine's gate (`harness/gate-fixture.ts`), with a real worker spawned against it. */
const stand = (profile: Dial, reply: string | null = null): Stand => {
  const m: Machine = machineGate(profile, reply);
  return {
    spawn: async (repo, workerId, mode) => {
      let decision = 'never asked';
      const onPermission: SpawnOptions['onPermission'] = async (req) => {
        const answer: Decision = await m.ask(repo, { workerId, taskId: workerId.slice(-1), mode }, req);
        decision = typeof answer === 'string' ? answer : 'refused';
        return answer;
      };
      // A private home, as the pool gives every worker (`vendor-home.ts`): with none the worker refuses its turns, since
      // its calls cannot be held to the never-rules (2026-11-16).
      const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd: repo, onPermission }), workerId, mode, profile: profile === 'full-auto' ? 'full-auto' : profile, vendorHome: vendorHomeFor(workerId, 'codex') });
      // Aborted before the vendor's first byte: the gate is asked ahead of it, which is all this measures.
      const stream = worker.send('build the thing', AbortSignal.abort())[Symbol.asyncIterator]();
      await stream.next();
      await stream.return?.(undefined);
      await worker.close();
      return decision;
    },
    ask: (repo) => m.ask(repo, { workerId: 'e133-ask', taskId: '0', mode: 'implement' }, WRITE),
    cards: m.cards,
    sessionCards: () => m.cards().filter((c) => c.tool === TOOL),
    granted: m.granted,
    store: m.store,
  };
};

/** What every case here starts from: two repos on this machine — the drive had two projects — and one stand at
 *  one dial over both of them. */
type Case = Checks & { readonly ok: boolean };
const twoRepos = async (profile: Dial, reply: string | null = null): Promise<{ readonly a: string; readonly b: string; readonly s: Stand }> => ({ a: await tempRepo(), b: await tempRepo(), s: stand(profile, reply) });

// ── 1 and 2: the dial grants it, and says so once ───────────────────────────────────────────────────────────

// Any card that does go up is answered wherever the case expects none, so a regression reads as a red line and
// never as an eval that hangs on a question nobody is there to answer.
const noCard = async (): Promise<Case> => {
  const { a, b, s } = await twoRepos('auto-edits', 'allow');
  const first = await s.spawn(a, 'e133-w1', 'implement');
  const second = await s.spawn(b, 'e133-w2', 'implement');
  return held([
    [`two workers in two repos: zero permission.request with tool ${TOOL}`, s.sessionCards().length === 0],
    ['nothing else was carded either', s.cards().length === 0],
    ['each session was granted by the dial, not by an answer', [first, second].every((d) => d === 'allow')],
  ]);
};

const saidOnce = async (): Promise<Case> => {
  const { a, b, s } = await twoRepos('full-auto', 'allow');
  await s.spawn(a, 'e133-w3', 'implement');
  await s.spawn(a, 'e133-w3', 'implement');
  await s.spawn(b, 'e133-w4', 'implement');
  const lines = s.granted();
  return held([
    ['one line per session, and not one more', lines.length === BOTH],
    ['it names the dial that granted it, and that nobody was asked', lines.every((l) => l.endsWith('granted by full-auto, not asked'))],
    ['it names what was granted, whole', lines.every((l) => l.startsWith(CARD.what))],
    ['and no card stood beside it', s.cards().length === 0],
  ]);
};

// ── 3: once per machine ─────────────────────────────────────────────────────────────────────────────────────

const oncePerMachine = async (): Promise<Case> => {
  const { a, b, s } = await twoRepos('manual', 'always');
  const first = await s.spawn(a, 'e133-w5', 'implement');
  const second = await s.spawn(b, 'e133-w6', 'implement');
  const rows = s.store.grants(b);
  const kept = rows.ok ? rows.value : [];
  return held([
    ['the first worker is asked, once', s.sessionCards().length === 1],
    ['and the answer is the "always" the developer gave', first === 'always'],
    ['a worker in a repo briefy has never seen is not asked again', s.sessionCards().length === 1 && second === 'allow'],
    ['the grant is keyed on the reach, not on a checkout', kept.map((g) => `${g.tool} ${g.target}`).join('') === `${TOOL} ${CARD.blastRadius}`],
    ['and it is listed — so revocable — from the other repo', kept.length === 1],
  ]);
};

// ── 4: the reviewer's session ───────────────────────────────────────────────────────────────────────────────

const reviewerReads = async (): Promise<Case> => {
  const { a, b, s: asked } = await twoRepos('manual', 'allow');
  await asked.spawn(a, 'e133-w7', 'review');
  const card = asked.sessionCards()[0];
  const dialled = stand('auto-edits', 'allow');
  const granted = await dialled.spawn(b, 'e133-w8', 'review');
  return held([
    ['a review session says it only looks', card?.what === codexApproval({ cwd: '/w', mode: 'review' }).what && card.what !== CARD.what],
    ['its reach is the read-only shell, and says nothing about files', card?.reach === 'read-only shell in the worktree'],
    ['and a reach that only reads is never irreversible', card?.reversible === true],
    ['on the dial a reviewer is not asked at all', granted === 'allow' && dialled.cards().length === 0],
  ]);
};

// ── 5: nothing else was widened ─────────────────────────────────────────────────────────────────────────────

const stillFenced = async (): Promise<Case> => {
  const { a, b, s: filed } = await twoRepos('manual', 'allow');
  await filed.spawn(a, 'e133-w9', 'investigate');
  // The card's answer is a refusal here, so an allow can only be the dial's.
  const dialled = stand('auto-edits', 'deny');
  const granted = await dialled.spawn(b, 'e133-w0', 'investigate');
  const ordinary = stand('manual', 'always');
  await ordinary.ask(a);
  await ordinary.ask(b);
  return held([
    ['below the dial a task filed to read and report is still asked before an editing session', filed.sessionCards().length === 1],
    ['and the question is still the whole session, not one call', filed.sessionCards()[0]?.reach === 'files and shell in the worktree'],
    ['on the dial it starts as a build task does: granted, with no card', granted === 'allow' && dialled.cards().length === 0],
    ['an ordinary "always" is still one repo’s: the second repo asked again', ordinary.cards().length === BOTH],
  ]);
};

await runEval<Checks>({
  id: 'e133',
  casesPath: 'src/evals/sets/e133.jsonl',
  defaultLimit: 5,
  columns: [OK_COLUMN, { key: 'passed', label: 'accept lines held', align: 'right' }],
  footer: 'gate: two workers in two repos raise no card under auto-edits · the dial’s grant is said once per session · below the dial it is asked once per machine · a read-only session is never called irreversible · nothing else widened',
  run: async () => [
    await caseGroup('e133', 'session-card', [
      ['e133-01 two workers, two repos, no card', noCard],
      ['e133-02 the dial’s grant is said once per session', saidOnce],
      ['e133-03 below the dial, asked once per machine', oncePerMachine],
      ['e133-04 a reviewer’s session only reads, and is undoable', reviewerReads],
      ['e133-05 nothing else was widened', stillFenced],
    ]),
  ],
});
