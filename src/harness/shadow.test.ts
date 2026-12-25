// Part E item 3, split 3 — shadow mode: full-auto asked for is not full-auto in force.
//
// Since 2026-09-14 shadow asks nobody (the owner: "that was the whole point of shadow mode"): no card goes up for the
// owner to answer, so nothing writes a `shadow.compared` row, and what is left here is what reads the rows already
// written — the rate, the offer, the switch — and what shadow still holds back. The rows below are written the way the
// answerer used to write them.
import { describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { createAnswerer } from './answers.js';
import { bootHarness } from './fixture.js';
import { agreementIn, agreementLine, DEFAULT_PROFILE, dialledIn, inForce, mayConfirm, shadowDigestLine, shadowState, shadowStatus, switchedOn, type Agreement, type ShadowState, type ShadowStatus } from './shadow.js';
import { digestText } from './digest.js';
import { bootShared, type Booted, type Shared } from './boot.js';
import { attachTo } from '../evals/kit.js';
import { NO_AUTH } from '../evals/scripted.js';
import { gitSync, tempDir, tempRepo } from '../workers/fixture.js';
import { frameInput } from '../evals/frame-fixture.js';
import { modalsOf } from '../ui/screens/cockpit-modals.js';
import { drawModal } from '../ui/screens/cockpit-dialog.js';
import { canvasOf } from '../ui/screens/canvas.js';

const REPO = '/repo';
const NOW = 1_000_000;
const [FIRST, SECOND] = ['exponential backoff', 'a fixed 5s delay'];
/** The dial's one line for full-auto not switched on (`shadow.ts notSwitchedOn`). */
const NOT_ON = 'not switched on: finished work waits for your /merge · /mode, then ↵ switches it on';

type Verdict = 'agreed' | 'differed' | 'unclear';

type Room = {
  /** One answer compared, as the answerer wrote it while shadow still raised cards: the verdict, under the rules as
   *  they stand. */
  readonly compared: (verdict?: Verdict) => void;
  readonly agreement: () => ReturnType<typeof agreementIn>;
  /** What the client is sent, and what `/decisions` prints — the two surfaces the item says must agree. */
  readonly status: () => ReturnType<typeof shadowStatus>;
  readonly digest: () => string;
  readonly store: Parameters<typeof shadowDigestLine>[0];
  /** A rule filed: the rows written after it carry another rule set. */
  readonly keep: () => void;
  readonly seen: readonly Stamped[];
};

/** One store in whichever state this case is about, with a log of compared answers written into it. */
const room = (state: ShadowState): Room => {
  const h = bootHarness();
  let rules = 0;
  let n = 0;
  return {
    seen: h.seen,
    compared: (verdict = 'agreed') => {
      n += 1;
      // Stamped by the bus and kept in the store under the repo, as `boot.ts`'s own subscription keeps every event.
      h.bus.emit({ type: 'shadow.compared', taskId: String(n), question: `q ${String(n)}`, owner: FIRST, supervisor: verdict === 'differed' ? SECOND : FIRST, verdict, rules: `rules-${String(rules)}` });
      const stamped = h.seen.at(-1);
      if (stamped !== undefined) h.store.appendEvent({ ...stamped, repo: REPO });
    },
    agreement: () => agreementIn(h.store, REPO),
    status: () => shadowStatus(h.store, REPO, state),
    digest: () => digestText(h.store, REPO, NOW, shadowDigestLine(h.store, REPO, state)),
    store: h.store,
    keep: () => {
      rules += 1;
    },
  };
};

describe('the state machine: full-auto asked for is not full-auto in force', () => {
  it('is off on every dial but full-auto, whatever this repo has confirmed', () => {
    for (const profile of ['manual', 'auto-edits', 'plan'] as const) {
      expect(shadowState({ profile, confirmed: false })).toBe('off');
      expect(shadowState({ profile, confirmed: true })).toBe('off');
    }
  });

  it('is shadow the first time full-auto is asked for, and live once it is confirmed', () => {
    expect(shadowState({ profile: 'full-auto', confirmed: false })).toBe('shadow');
    expect(shadowState({ profile: 'full-auto', confirmed: true })).toBe('live');
  });

  it('runs a worker under the position below while the owner is still deciding', () => {
    // The dial still **says** full-auto — that is what was asked for, and a dial that snapped back would lie —
    // but nothing that acts reads the word: it reads this.
    expect(inForce('full-auto', 'shadow')).toBe('auto-edits');
    expect(inForce('full-auto', 'live')).toBe('full-auto');
    expect(inForce('manual', 'off')).toBe('manual');
    expect(inForce('plan', 'off')).toBe('plan');
  });

  // R20 pass 6, filed: `profile.changed` carried the state word too, and nothing read it. The one carrier is this.
  it('says a dial move as two facts, the second being where the run stands — with its rate and whether it may be taken', () => {
    const h = bootHarness();
    const dial = dialledIn({ store: h.store, bus: h.bus, repo: REPO, profile: () => 'full-auto', state: () => 'shadow', here: () => true, keep: () => Promise.resolve(), pool: () => undefined });
    dial.set('full-auto');
    const said = h.seen.filter((e) => e.type === 'profile.changed' || e.type === 'shadow.changed').map((e) => (e.type === 'shadow.changed' ? `${e.type} ${e.state}` : e.type));
    expect(said).toEqual(['profile.changed', 'shadow.changed shadow']);
    expect(h.seen.find((e) => e.type === 'shadow.changed')).toMatchObject({ line: dial.status().line, mayConfirm: true });
  });
});

// The owner, 2026-09-14. Shadow raised a card here with the supervisor's would-be answer on it; it raises none now, and
// the one thing this file owns about that is that no comparison is written for an answer nobody was asked for.
describe('shadow asks nobody, so nothing is compared', () => {
  it('answers a worker’s question in shadow and writes the decision, never a comparison', async () => {
    const h = bootHarness();
    const answerer = createAnswerer({ store: h.store, asker: h.asker, bus: h.bus, repo: REPO, dial: () => 'full-auto', supervisor: () => Promise.resolve({ text: FIRST, reason: 'the API is rate limited' }) });
    expect(await answerer.ask({ taskId: '7', workerId: 'w' }, 'should the retry back off exponentially?', [FIRST, SECOND])).toHaveProperty('answer', expect.stringContaining('Nobody answered; briefy decided for you'));
    expect(h.seen.filter((e) => e.type === 'question.asked' || e.type === 'shadow.compared')).toEqual([]);
    expect(h.seen.filter((e) => e.type === 'decision.made')).toHaveLength(1);
    expect(agreementLine(agreementIn(h.store, REPO))).toBe(NOT_ON);
  });
});

describe('what the rate is made of', () => {
  it('counts the unclear, keeps them out of the rate and the twenty, and says how many', () => {
    const r = room('shadow');
    r.compared('agreed');
    r.compared('unclear');
    const a = r.agreement();
    expect(a).toMatchObject({ answered: 2, agreed: 1, differed: 0, unclear: 1 });
    // Scoring it as agreement would flatter the supervisor; dropping it would hide how often it cannot be judged.
    expect(agreementLine(a)).toBe('shadow: agreed 1 of 1 (100%), permissions not counted, 1 unclear · can switch on');
  });
});

/** How many compared answers a run of the old shadow left behind. Nothing writes these any more (T69); a repo
 *  that went through it keeps them, and they are what the rate is still printed from. */
const RUN = 20;

/** Twenty cards of one verdict under a dial in shadow, and how many times the switch was written down. */
const twentyOf = (verdict: 'agreed' | 'unclear', whileKept: 'nothing lands' | 'a card lands' = 'nothing lands'): { readonly dial: ReturnType<typeof dialledIn>; readonly kept: () => number } => {
  let kept = 0;
  const row = (i: number, v: 'agreed' | 'differed' | 'unclear'): Stamped => ({ type: 'shadow.compared', taskId: String(i), question: `q ${String(i)}`, owner: FIRST, supervisor: FIRST, verdict: v, rules: '', seq: i, at: NOW });
  const rows = Array.from({ length: RUN }, (_, i) => row(i, verdict));
  const keep = (): Promise<void> => {
    kept += 1;
    // A card answered while the confirm is being written down reaches the log in the middle of the switch.
    if (whileKept === 'a card lands') rows.push(row(RUN, 'differed'));
    return Promise.resolve();
  };
  const dial = dialledIn({ store: { recent: () => ok(rows) }, bus: bootHarness().bus, repo: REPO, profile: () => 'full-auto', state: () => 'shadow', here: () => true, keep, pool: () => undefined });
  return { dial, kept: () => kept };
};

it('tells the running workers the dial when its switch is taken, whether or not it could be saved', async () => {
  const told: string[] = [];
  const dial = dialledIn({ store: { recent: () => ok([]) }, bus: bootHarness().bus, repo: REPO, profile: () => 'full-auto', state: () => 'shadow', here: () => false, keep: () => Promise.reject(new Error('the disk is full')), pool: (p) => { told.push(p); } });
  await expect(dial.confirm()).rejects.toThrow('the disk is full');
  expect(told).toEqual([inForce('full-auto', 'shadow')]);
});

/** A run of the old shadow, n answers long and all of them agreed. */
const after = (n: number): Agreement => ({ answered: n, agreed: n, differed: 0, unclear: 0, ruleSets: 1 });

describe('the offer: one card, and only ever the owner’s (T69)', () => {
  // T69: the offer used to rest on twenty compared answers. Nothing writes a `shadow.compared` row since shadow
  // stopped raising cards, so a repo that had not already earned its twenty could never earn them — the dial read
  // `full-auto` and the disposition went on holding every finished task. The offer stands on a real repo now.
  it('is offered on a repo whatever the log holds, and never on a folder git has never seen', () => {
    expect([mayConfirm(REPO), mayConfirm('')]).toEqual([true, false]);
  });

  it('says so in the line, with nothing left to count toward', () => {
    const none: Agreement = { answered: 0, agreed: 0, differed: 0, unclear: 0, ruleSets: 1 };
    const some: Agreement = { answered: 5, agreed: 4, differed: 1, unclear: 0, ruleSets: 1 };
    expect(agreementLine(none)).toContain('switches it on');
    // A repo that went through the old shadow keeps what it measured: the rate is still printed, it just no
    // longer decides.
    expect(agreementLine(some)).toContain('agreed 4 of 5');
    expect(agreementLine(some)).toContain('can switch on');
  });

  it('and the daemon takes the switch on an unclear run, because the count is no longer what it rests on', async () => {
    const { dial, kept } = twentyOf('unclear');
    const took = await dial.confirm();
    expect([took.ok, kept(), dial.status().mayConfirm]).toEqual([true, 1, true]);
  });

  // R20 pass 6 review: taken, the switch answered with the line that offered it, so it said "can switch on" after it
  // was on. It says what it was taken on, which is the part of the line that was never an offer.
  // Its third review: that answer read the log again after the confirm was written down, so a card landing in between
  // made it state a rate the switch was never granted on.
  it('says, once taken, what it was taken on, and offers nothing', async () => {
    const { dial, kept } = twentyOf('agreed', 'a card lands');
    const took = await dial.confirm();
    expect([took.ok ? took.value : took.error, kept()]).toEqual(['Full-auto is on for this repo. Finished work that the project’s own checks pass and a fresh review clears merges itself. Work no project check covers yet, and money, secrets and anything outward, still wait for you. /mode auto-edits takes it back.', 1]);
  });

  // 2026-09-14: no countdown, and since T69 nothing to count toward either — what the line says is what shadow
  // still holds and that the owner may end it.
  it('says what shadow holds until the switch is taken, and that it may be taken now', () => {
    expect(agreementLine(after(0))).toContain('finished work waits for your /merge');
    expect(agreementLine(after(0))).not.toContain('to compare');
    expect(agreementLine(after(0))).toContain('switches it on');
  });

  // R20 pass 6, filed: only worker questions are compared, since only they are raised with the supervisor's would-be
  // answer on them — in shadow a permission card carries none (third review) — so the line says what its count is.
  it('says the count is worker questions, and that permission cards are not in it', () => {
    expect(agreementLine(after(RUN))).toContain(`agreed ${String(RUN)} of ${String(RUN)} (100%), permissions not counted · can switch on`);
    expect(agreementLine(after(0))).toBe(NOT_ON);
  });

  it('never prints a percentage it cannot stand behind', () => {
    // Nothing compared is not the same as disagreeing every time, and `0%` would read as the second.
    const none = { answered: 3, agreed: 0, differed: 0, unclear: 3, ruleSets: 1 };
    expect(agreementLine(none)).toContain('none of 3 could be compared yet');
    expect(agreementLine(none)).not.toContain('0%');
    // …and one that differed is not a hundred percent: rounded, 199 of 200 read as full agreement on the line the
    // switch is offered off (R20 pass 6, second review). Down, and from the counts: 29/100 × 100 is 28.999… in
    // floating point, which floors to a 28 nobody measured.
    const lines = [run(199, 1, 0), run(12, 2, 0), run(29, 71, 0)].map((a) => agreementLine(a).split(/,| · /u)[0]);
    expect(lines).toEqual(['shadow: agreed 199 of 200 (99%)', 'shadow: agreed 12 of 14 (85%)', 'shadow: agreed 29 of 100 (29%)']);
  });

  // It said "every question is still yours" until 2026-09-14 — in front of an owner who was asked nothing on that dial —
  // and so did the empty digest right under it (R20 review). The sixth walk, 2026-11-29: one state said three ways —
  // "not yet" answered one sentence, `/status` another — so the dial, the answer and a held row say the one line.
  it('says what waits on you before there is any rate, in the one line the `not yet` answer says too', () => {
    const said = room('shadow').digest();
    expect([said.startsWith(NOT_ON), said.includes('still yours')]).toEqual([true, false]);
  });
});

describe('a rule filed mid-run is annotated, not reset and not hidden', () => {
  it('says the run is not one clean run once the rules have moved under it', () => {
    const r = room('shadow');
    r.compared();
    r.keep();
    r.compared();
    const a = r.agreement();
    // The count survives — resetting it would let a bad rate be erased by writing a rule — and the line says
    // what happened, because a rate earned under two rule sets read as one would be the quieter lie.
    expect(a.answered).toBe(2);
    expect(a.ruleSets).toBe(2);
    expect(agreementLine(a)).toContain('your rules changed 1× while this ran');
  });

  it('and says nothing of the sort while they have not', () => {
    const r = room('shadow');
    r.compared();
    r.compared();
    expect(agreementLine(r.agreement())).not.toContain('your rules changed');
  });
});

describe('one number, read everywhere', () => {
  it('the digest prints the rate the dial dialog offers the switch with, off the same number', () => {
    const r = room('shadow');
    r.compared('agreed');
    r.compared('differed');
    const said = r.status();
    // The item's own check: one test reading both. The digest's first line **is** the dialog's sentence — not a
    // second rendering of the same figures, which is how two surfaces come to disagree in front of the owner.
    expect(said.line).toContain('agreed 1 of 2 (50%)');
    expect(r.digest().startsWith(said.line)).toBe(true);
  });

  it('and prints nothing of the sort where the repo is not in shadow', () => {
    const r = room('live');
    expect(shadowDigestLine(r.store, REPO, 'live')).toBe('');
    expect(r.digest()).not.toContain('shadow:');
  });

  it('the dial dialog’s line and the rate the offer is made off are the same fact', () => {
    const r = room('shadow');
    r.compared();
    const a = r.agreement();
    const h = bootHarness();
    // `shadowStatus` is what the client is sent; it must be `agreementIn` and `agreementLine` and nothing else.
    expect(shadowStatus(r.store, REPO, 'shadow')).toEqual({ state: 'shadow', line: agreementLine(a), mayConfirm: mayConfirm(REPO) });
    // Off shadow there is no rate to print at all: a digest that reported one for every repo is one nobody reads.
    expect(shadowStatus(h.store, REPO, 'live')).toEqual({ state: 'live', line: '', mayConfirm: false });
  });
});

/** One daemon with a repo that has run a full shadow and two folders that are not repos, all dialled to full-auto. */
const bareFolders = async (fullAuto: readonly string[]): Promise<{ readonly repo: Booted; readonly bare: Booted; readonly other: Booted; readonly shared: Shared; readonly bareDir: string; readonly stop: () => Promise<void> }> => {
  const shared = await bootShared({ cwd: await tempDir(), db: ':memory:', auth: NO_AUTH, workers: 'none', preferred: null });
  if (!shared.ok) throw new Error(shared.error);
  await shared.value.save({ fullAuto: [...fullAuto] });
  const bareDir = await tempDir();
  const [repo, bare, other] = [await attachTo(shared.value, await tempRepo(), []), await attachTo(shared.value, bareDir, []), await attachTo(shared.value, await tempDir(), [])];
  for (let i = 0; i < RUN; i += 1) repo.bus.emit({ type: 'shadow.compared', taskId: String(i), question: `q ${String(i)}`, owner: 'a', supervisor: 'a', verdict: 'agreed', rules: '' });
  // Each dial moved by hand, and saved: a folder nobody dialled is on full-auto switched on (`switchedOn`), so these
  // stand for folders whose owner moved the dial and must take the card again.
  for (const b of [repo, bare, other]) b.tasks.setProfile('auto-edits');
  for (const b of [repo, bare, other]) b.tasks.setProfile('full-auto');
  await vi.waitFor(() => { expect(Object.keys(shared.value.config().dials)).toHaveLength(3); });
  const stop = async (): Promise<void> => {
    for (const b of [repo, bare, other]) await b.stop();
    await shared.value.close();
  };
  return { repo, bare, other, shared: shared.value, bareDir, stop };
};

// R20 pass 6, filed: `''` is every folder that is not a repo at once, so a bare folder could keep no confirm of its
// own. The owner's run of 2026-09-25 dialled full-auto on a bare folder, Briefy ran `git init` there, and the repo sat
// in shadow with no card — every finished task waited in silence for a `/merge`. The confirm is kept by folder now,
// the key the dial is kept by: a bare folder and the repo `git init` makes of it are one key, and no other folder's.
describe('a folder that is not a git repo', () => {
  it('counts no other repo’s answers, offers the switch, and keeps a confirm no other bare folder reads', async () => {
    const r = await bareFolders([]);
    const offered = r.bare.tasks.shadow();
    expect(offered.line).not.toContain('agreed');
    const took = await r.bare.tasks.confirmFullAuto();
    expect([offered.mayConfirm, took.ok, r.bare.tasks.shadow().state, r.other.tasks.shadow().state]).toEqual([true, true, 'live', 'shadow']);
    await r.stop();
  });

  it('keeps it through `git init`: the repo that folder becomes is live', async () => {
    const r = await bareFolders([]);
    await r.bare.tasks.confirmFullAuto();
    gitSync(r.bareDir, ['init', '-q']);
    const again = await attachTo(r.shared, r.bareDir, []);
    again.tasks.setProfile('full-auto');
    expect(again.tasks.shadow().state).toBe('live');
    await again.stop();
    await r.stop();
  });

  it('reads no confirm an earlier build kept under the empty key', async () => {
    const r = await bareFolders(['']);
    expect([r.bare.tasks.shadow().state, r.other.tasks.shadow().state]).toEqual(['shadow', 'shadow']);
    await r.stop();
  });
});

/** A terminal wider than the dialog, so the only cut is the dialog's own — and the whole of it is the dialog's room. */
const SCREEN = { x: 0, y: 0, w: 120, h: 40 };
const WHERE = { held: SCREEN, size: { cols: SCREEN.w, rows: SCREEN.h } };

/** The dial dialog as the cockpit draws it over a repo whose run stands at `shadow`: each row, as text. */
const dialogRows = (shadow: ShadowStatus): readonly string[] => {
  const f = frameInput();
  const top = modalsOf({ ...f, ui: { ...f.ui, dial: true, profile: 'full-auto', shadow } }, { cols: SCREEN.w, dock: SCREEN.w, menuRoom: SCREEN.h }).at(-1);
  const canvas = canvasOf(SCREEN.w, SCREEN.h, 'base');
  if (top !== undefined) drawModal(canvas, top, WHERE);
  return canvas.rowsOut().map((row) => row.cells.map((cell) => cell.text).join(''));
};

/** Whole: every word, in order — on one row, or wrapped onto the next where the dialog's indent leaves the line a
 *  column short (the asking shape, 2026-09-16). Wrapped is whole; cut is not. */
const drawnWhole = (shadow: ShadowStatus, text: string = shadow.line): boolean => dialogRows(shadow).map((row) => row.replaceAll('│', ' ').trim()).join(' ').replace(/\s+/gu, ' ').includes(text);
const inShadow = (a: Agreement): ShadowStatus => ({ state: 'shadow', line: agreementLine(a), mayConfirm: mayConfirm(REPO) });
const run = (agreed: number, differed: number, unclear: number): Agreement => ({ answered: agreed + differed + unclear, agreed, differed, unclear, ruleSets: 1 });

// R20 pass 6 review: the dial dialog is 76 columns and cuts every row at its edge. The offer's note on permission cards
// and the countdown of a run with unclear answers both sat past the cut, so where the switch is taken neither was
// on screen. The line leads with what the switch is taken on, and each state's line fits where the dialog has room.
describe('the dial dialog, where the switch is taken', () => {
  it('draws every line of a run still counting whole, at any count the window holds, and the lines without a run', () => {
    const lines = [inShadow(run(0, 0, 0)), shadowStatus({ recent: () => ok([]) }, '', 'shadow'), inShadow(run(12, 2, 3)), inShadow(run(10, 9, 181)), inShadow(run(0, 0, 200))];
    expect(lines.map((l) => drawnWhole(l))).toEqual([true, true, true, true, true]);
    // A rule filed mid-run is the one note that does not fit beside the rest, so it goes after the countdown.
    expect(drawnWhole(inShadow({ ...run(12, 2, 3), ruleSets: 3 }), 'shadow: agreed 12 of 14 (85%), permissions not counted, 3 unclear · can switch on')).toBe(true);
  });

  it('draws what the switch is taken on whole at any count, and the whole offer on a twenty-card run', () => {
    const offer = inShadow(run(17, 3, 0));
    const long = [inShadow(run(17, 3, 4)), inShadow(run(100, 0, 100)), inShadow(run(150, 49, 1))];
    const taken = long.map((l) => l.line.split(' · ')[0] ?? '');
    expect([drawnWhole(offer), ...long.map((l, i) => drawnWhole(l, taken[i]))]).toEqual([true, true, true, true]);
    // Past the cut goes only what the dialog's own button says: the rate, the note and the unclear are all before it.
    expect([offer.line, ...taken]).toEqual([
      'shadow: agreed 17 of 20 (85%), permissions not counted · can switch on',
      'shadow: agreed 17 of 20 (85%), permissions not counted, 4 unclear',
      'shadow: agreed 100 of 100 (100%), permissions not counted, 100 unclear',
      'shadow: agreed 150 of 199 (75%), permissions not counted, 1 unclear',
    ]);
  });
});

describe('the default dial', () => {
  it('starts a folder nobody dialled on full-auto, switched on; a dial someone moved needs the card again', () => {
    expect(DEFAULT_PROFILE).toBe('full-auto');
    expect(switchedOn({ dials: {}, fullAuto: [] }, '/w/new')).toBe(true);
    expect(switchedOn({ dials: { '/w/moved': 'full-auto' }, fullAuto: [] }, '/w/moved')).toBe(false);
    expect(switchedOn({ dials: { '/w/taken': 'full-auto' }, fullAuto: ['/w/taken'] }, '/w/taken')).toBe(true);
    expect(switchedOn({ dials: {}, fullAuto: [] }, '')).toBe(false);
  });
});
