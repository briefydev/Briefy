// The ratchet on `.briefy.json`: a worker may tighten the repo's declaration, never loosen it on its own. The
// comparison is one function, read here field by field in both directions; the merge is read on a real repo, every way
// it lands, with what the checkout holds afterwards as the claim.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { DECLARATION, type Declaration } from './checks.js';
import { ratchetOf } from './declared-ratchet.js';
import { createCurator } from '../memory/curator.js';
import { createPrRoad } from './pr-auto.js';
import { mergeTask, revertMerge } from './results.js';
import { answering, board, git, readyTask, type Card } from './task-fixture.js';
import type { Origin } from '../memory/work-origin.js';
import { createBus } from '../core/events.js';

const MAIN = 'never merge to main';
const declared = (o: Partial<Declaration> = {}): Declaration => ({ checks: [{ name: 'unit', run: 'npm test' }], ask: [MAIN], ...o });

describe('ratchetOf', () => {
  it('reads a check added as tighter, and one removed or re-pointed as looser', () => {
    expect(ratchetOf(declared(), declared({ checks: [{ name: 'unit', run: 'npm test' }, { name: 'e2e', run: 'npm run e2e' }] }))).toEqual({ tighter: ["adds the check 'e2e'"], looser: [] });
    expect(ratchetOf(declared(), declared({ checks: [] }))).toEqual({ tighter: [], looser: ["removes the check 'unit'"] });
    expect(ratchetOf(declared(), declared({ checks: [{ name: 'unit', run: 'true' }] }))).toEqual({ tighter: [], looser: ["changes the check 'unit' to run `true`"] });
  });

  // A `keeps` limit widened lands no looser than a command changed: the check holds work to both.
  it('reads a check whose keeps or limits changed, with its command the same, as looser', () => {
    const film = (seconds: number) => declared({ checks: [{ name: 'render', run: 'make reel', keeps: [{ file: 'out/reel.mp4', seconds: [1, seconds] }] }] });
    const moved = ratchetOf(film(30), film(90));
    expect([moved.tighter.length, moved.looser.length]).toEqual([0, 1]);
    expect(moved.looser[0]).toContain("changes the check 'render' to run `make reel` with ");
    expect(moved.looser[0]).toContain('"seconds":[1,90]');
    expect(ratchetOf(film(30), film(30))).toEqual({ tighter: [], looser: [] });
  });

  it('reads slow verdict additions as tighter independently of executable check names', () => {
    const base = declared({ checks: [{ name: 'full', run: 'true' }] });
    const full = { name: 'full', verdict: '~/.local/state/briefy-gate/verdicts/{tree}.json' };
    const held = declared({ ...base, slowChecks: [full] });
    expect(ratchetOf(base, held)).toEqual({ tighter: ["adds the slow check 'full'"], looser: [] });
    expect(ratchetOf(held, declared({ ...base, slowChecks: [full, { name: 'host', verdict: 'host/{tree}.json' }] }))).toEqual({ tighter: ["adds the slow check 'host'"], looser: [] });
  });

  it('reads slow verdict removals and repointing as looser while ignoring order', () => {
    const full = { name: 'full', verdict: '~/.local/state/briefy-gate/verdicts/{tree}.json' };
    const host = { name: 'host', verdict: 'host/{tree}.json' };
    const held = declared({ slowChecks: [full, host] });
    expect(ratchetOf(held, declared({ slowChecks: [host] }))).toEqual({ tighter: [], looser: ["removes the slow check 'full'"] });
    expect(ratchetOf(held, declared())).toEqual({ tighter: [], looser: ["removes the slow check 'full'", "removes the slow check 'host'"] });
    expect(ratchetOf(declared({ slowChecks: [full] }), declared({ slowChecks: [] }))).toEqual({ tighter: [], looser: ["removes the slow check 'full'"] });
    expect(ratchetOf(held, declared({ slowChecks: [{ ...full, verdict: 'elsewhere/{tree}.json' }, host] }))).toEqual({ tighter: [], looser: ["changes the slow check 'full' to read verdict `elsewhere/{tree}.json`"] });
    expect(ratchetOf(held, declared({ slowChecks: [{ ...full, name: 'renamed' }, host] }))).toEqual({ tighter: ["adds the slow check 'renamed'"], looser: ["removes the slow check 'full'"] });
    expect(ratchetOf(held, declared({ slowChecks: [host, full] }))).toEqual({ tighter: [], looser: [] });
  });

  it('reads a line added as tighter and a line removed as looser, whatever its words say', () => {
    expect(ratchetOf(declared(), declared({ ask: [MAIN, 'ask me before deploy to production'] })).tighter).toEqual(["adds the rule 'ask me before deploy to production'"]);
    expect(ratchetOf(declared(), declared({ ask: [] })).looser).toEqual([`removes the rule '${MAIN}'`]);
    expect(ratchetOf(declared(), declared({ ask: [MAIN, 'never ask me'] }))).toEqual({ tighter: ["adds the rule 'never ask me'"], looser: [] });
  });

  it('reads a limit lowered as tighter and one raised as looser — from the default where the file leaves it out', () => {
    expect(ratchetOf(declared({ limits: { queued: 8 } }), declared({ limits: { queued: 4 } })).tighter).toEqual(['lowers queued from 8 to 4']);
    expect(ratchetOf(declared(), declared({ limits: { queued: DEFAULT_LIMITS.queued + 1 } })).looser).toEqual([`raises queued from ${String(DEFAULT_LIMITS.queued)} to ${String(DEFAULT_LIMITS.queued + 1)}`]);
    expect(ratchetOf(declared({ limits: { here: 1 } }), declared()).looser).toEqual([`raises here from 1 to ${String(DEFAULT_LIMITS.here)}`]);
  });

  it('reads any change of policy, merge or attribution as looser: the team’s words have no tighter way', () => {
    expect(ratchetOf(declared({ merge: 'squash' }), declared({ merge: 'rebase', policy: 'light', attribution: 'model' })).looser).toEqual(['changes policy from (unset) to light', 'changes merge from squash to rebase', 'changes attribution from (unset) to model']);
  });

  it('marks the first checks: none or no slow checks before, some after — and never a first file of rules or limits alone', () => {
    const none: Declaration = { checks: [] };
    expect(ratchetOf(none, { checks: [{ name: 'unit', run: 'npm test' }] })).toEqual({ tighter: ["adds the check 'unit'"], looser: [], first: true });
    expect(ratchetOf(none, { checks: [], slowChecks: [{ name: 'full', verdict: 'v/{tree}.json' }] }).first).toBe(true);
    expect(ratchetOf(none, { checks: [], ask: [MAIN], limits: { queued: 4 } }).first).toBeUndefined();
    expect(ratchetOf({ checks: [], slowChecks: [{ name: 'full', verdict: 'v/{tree}.json' }] }, { checks: [{ name: 'unit', run: 'npm test' }], slowChecks: [{ name: 'full', verdict: 'v/{tree}.json' }] }).first).toBeUndefined();
    expect(ratchetOf('malformed', { checks: [{ name: 'unit', run: 'npm test' }] }).first).toBeUndefined();
    // A check that keeps files builds the work and is no gate: alone it is no first check; with a test, the card names it.
    const film = { name: 'render', run: 'npm run render', keeps: [{ file: 'out/final.mp4' }] };
    expect(ratchetOf(none, { checks: [film] }).first).toBeUndefined();
    expect(ratchetOf(none, { checks: [film, { name: 'unit', run: 'npm test' }] })).toEqual({ tighter: ["adds the check 'render'", "adds the check 'unit'"], looser: [], first: true, builds: ['out/final.mp4'] });
    expect(ratchetOf({ checks: [film] }, { checks: [film, { name: 'unit', run: 'npm test' }] }).first).toBe(true);
  });

  it('reads a declaration that does not read, on either side, as looser — and nothing moved as nothing', () => {
    expect(ratchetOf(declared(), 'malformed').looser).toEqual([`leaves ${DECLARATION} unreadable`]);
    expect(ratchetOf('malformed', declared()).looser).toEqual([`replaces a ${DECLARATION} that did not read`]);
    expect(ratchetOf(declared({ limits: { queued: 4 } }), declared({ limits: { queued: 4 } }))).toEqual({ tighter: [], looser: [] });
  });
});

const UNIT = { name: 'unit', run: 'true' };
const BASE = { checks: [UNIT], ask: [MAIN] };
const NO_CHECKS = { checks: [], ask: [MAIN] };
const NO = 'refs/briefy/declared-no';
const text = (o: object): string => `${JSON.stringify(o, null, 2)}\n`;

type Ready = Awaited<ReturnType<typeof readyTask>>;
type Merged = { readonly repo: string; readonly id: string; readonly ok: boolean; readonly said: string; readonly cards: readonly Card[]; readonly answered: string; readonly head: string; readonly theirs: string; readonly store: Ready['store'] };

/** The next `declared` line the bus carries: what the card's answer did. */
const nextDeclared = (bus: EventBus): Promise<string> =>
  new Promise((resolve) => {
    bus.subscribe((e) => {
      if (e.type === 'task.alert' && e.kind === 'declared') resolve(e.detail);
    });
  });

/** `base`: the team's declaration, `null` for none; `alone`: the branch changes nothing else; `origin`: the door it was
 *  filed through; `no`: the project's no to first checks is kept. */
type Merging = { readonly word?: string; readonly way?: 'merge' | 'rebase'; readonly auto?: true; readonly base?: object | null; readonly alone?: true; readonly origin?: Origin; readonly no?: true; /** The repo's commit-msg hook refuses every message. */ readonly refused?: true; /** The user commits MINE.md on their branch after the task began; with `same`, the worker writes it the same. */ readonly mine?: 'on top' | 'same'; /** The team declares a check of its own while the card is up. */ readonly meanwhile?: true; /** The user's branch already took the worker's version, after the task began. */ readonly held?: true };

/** The team's declaration, committed where there is one, and the project's no where it is kept. */
const teamDeclares = (repo: string, base: object | null, o: Merging): void => {
  if (base !== null || o.way !== undefined) {
    writeFileSync(join(repo, DECLARATION), text({ ...base, ...(o.way === undefined ? {} : { merge: o.way }) }));
    git(repo, ['add', DECLARATION]);
    git(repo, ['commit', '-q', '-m', 'the team’s declaration']);
  }
  if (o.no === true) git(repo, ['update-ref', NO, 'HEAD']);
};

/** The worker's commit: its version of the declaration, and with `alone` nothing else left of its work. */
const workerWrites = (path: string, version: string, o: Merging & { readonly repo: string }): void => {
  if (o.alone === true) git(path, ['rm', '-q', 'WORK.md']);
  writeFileSync(join(path, DECLARATION), version);
  git(path, ['add', DECLARATION]);
  git(path, ['commit', '-q', '-am', 'the worker edits the declaration']);
  if (o.refused === true) writeFileSync(join(o.repo, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\necho refused >&2\nexit 1\n', { mode: 0o755 });
  for (const at of o.mine === undefined ? [] : o.mine === 'same' ? [o.repo, path] : [o.repo]) mineIn(at);
  if (o.held === true) mineIn(o.repo, DECLARATION, version);
};
/** With `meanwhile`, the team's own check lands as the card goes up, before it is answered. */
const meanwhileIn = (bus: EventBus, repo: string, o: Merging): void => {
  if (o.meanwhile === true) bus.subscribe((e) => { if (e.type === 'question.asked') teamDeclares(repo, { checks: [UNIT] }, {}); });
};
const mineIn = (at: string, file = 'MINE.md', body = 'the user wrote this\n'): void => {
  writeFileSync(join(at, file), body);
  git(at, ['add', file]);
  git(at, ['commit', '-q', '-m', 'the user’s own commit']);
};

/** A task whose worker rewrote the declaration as `theirs`, merged the way `way` names, its card answered `word`. */
const versionOf = (base: object | null, theirs: object, o: Merging): string => text({ ...(base ?? {}), ...(o.way === undefined ? {} : { merge: o.way }), ...theirs });
const merging = async (theirs: object, o: Merging = {}): Promise<Merged> => {
  const base = o.base === undefined ? BASE : o.base, version = versionOf(base, theirs, o);
  const r = await readyTask({ ...(o.origin === undefined ? {} : { origin: o.origin }), before: (repo) => { teamDeclares(repo, base, o); } });
  workerWrites(r.path, version, { ...o, repo: r.repo });
  const { asker, bus, cards } = answering(o.word ?? 'leave it');
  const answered = nextDeclared(bus);
  meanwhileIn(bus, r.repo, o);
  const done = await mergeTask({ store: r.store, bus, asker }, r.repo, r.id, { auto: o.auto === true });
  const said = done.ok ? done.value : done.error, merged = done.ok && board(r.store, r.id)?.state === 'merged';
  return { repo: r.repo, id: r.id, ok: merged, said, cards, answered: said.includes('a card asks') || o.auto === true ? await answered : '', head: git(r.repo, ['show', `HEAD:${DECLARATION}`]), theirs: version, store: r.store };
};

const refs = (repo: string): string => git(repo, ['for-each-ref', '--format=%(refname)', 'refs/briefy/declared/']).trim();

/** The worker's `version` merged with nobody attached: the card cannot go up, and its question is kept in git. */
const unattended = async (r: Ready, version: string): Promise<Awaited<ReturnType<typeof mergeTask>>> => {
  writeFileSync(join(r.path, DECLARATION), version);
  git(r.path, ['add', DECLARATION]);
  git(r.path, ['commit', '-q', '-m', 'the worker edits the declaration']);
  return mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id);
};
/** The next start, its card answered `word`: the merge road is where a repo's boot asks what merges left. */
const nextStart = (r: Ready, word: string): { readonly answered: Promise<string>; readonly cards: readonly Card[]; readonly stop: () => Promise<void> } => {
  const { asker, bus, cards } = answering(word);
  const answered = nextDeclared(bus);
  const road = createPrRoad({ store: r.store, bus, asker, curator: createCurator(r.store, bus, r.repo), cwd: r.repo, repo: r.repo, dial: () => 'full-auto', auto: () => true, start: () => undefined, everyMs: 3_600_000 });
  return { answered, cards, stop: () => road.stop() };
};

describe('a merge whose branch moved the declaration', () => {
  it('lands a tightening with the work, silently, and the merge line names it', async () => {
    const m = await merging({ checks: [UNIT, { name: 'e2e', run: 'true' }] });
    expect([m.ok, m.head, m.cards]).toEqual([true, m.theirs, []]);
    expect(m.said).toContain(`${DECLARATION} tightened: adds the check 'e2e'`);
    // On full-auto nobody reads the merge's own line, so the room says it.
    expect((await merging({ checks: [UNIT, { name: 'e2e', run: 'true' }] }, { auto: true })).answered).toBe(`${DECLARATION} tightened: adds the check 'e2e'`);
  });

  it('merges the work but keeps yours where it loosens — squash, --no-ff and rebase alike', async () => {
    for (const way of [undefined, 'merge', 'rebase'] as const) {
      const m = await merging({ ask: [] }, way === undefined ? {} : { way });
      expect([way, m.ok, m.head === m.theirs, git(m.repo, ['status', '--porcelain'])]).toEqual([way, true, false, '']);
      expect([way, git(m.repo, ['show', 'HEAD:WORK.md'])]).toEqual([way, 'the worker wrote this\n']);
      expect(m.said).toContain(`kept your ${DECLARATION} — the worker's version removes the rule '${MAIN}'`);
    }
  });

  it('offers the worker’s version on a card, and "leave it" keeps yours and asks no more', async () => {
    const m = await merging({ ask: [] });
    expect(m.cards).toHaveLength(1);
    expect(m.cards[0]?.text).toContain(`removes the rule '${MAIN}'`);
    expect(m.cards[0]?.options).toEqual(['take it', 'leave it']);
    expect([m.answered, refs(m.repo)]).toEqual([`${DECLARATION} · kept yours; the worker's version was left`, '']);
  });

  it('writes and commits the worker’s version on "take it"', async () => {
    const m = await merging({ ask: [] }, { word: 'take it' });
    expect([m.answered, git(m.repo, ['show', `HEAD:${DECLARATION}`]), git(m.repo, ['status', '--porcelain']), refs(m.repo)]).toEqual([`${DECLARATION} · took the worker's version`, m.theirs, '', '']);
  });

  it('keeps the question in git, so a card nobody could answer is asked again at the next start', async () => {
    const r = await readyTask();
    const merged = await unattended(r, text({ checks: [], merge: 'rebase' }));
    expect([merged.ok, refs(r.repo)], merged.ok ? '' : merged.error).toEqual([true, `refs/briefy/declared/${r.id}`]);
    const start = nextStart(r, 'take it');
    expect(await start.answered).toBe(`${DECLARATION} · took the worker's version`);
    expect([start.cards[0]?.text.includes('changes merge from (unset) to rebase'), refs(r.repo), git(r.repo, ['show', `HEAD:${DECLARATION}`])]).toEqual([true, '', text({ checks: [], merge: 'rebase' })]);
    await start.stop();
  });
});

const hasNo = (repo: string): boolean => git(repo, ['for-each-ref', '--format=%(refname)', NO]).trim() === NO;
const E2E = { checks: [{ name: 'e2e', run: 'true' }] };

describe('a branch that brings a project its first checks', () => {
  it('lands the rest of the work and keeps its check file out until a card asks, in words of first checks — none declared or an empty list alike', async () => {
    for (const base of [null, NO_CHECKS] as const) {
      const m = await merging(E2E, { base });
      expect([m.ok, git(m.repo, ['show', 'HEAD:WORK.md']), m.head === m.theirs, m.cards.length]).toEqual([true, 'the worker wrote this\n', false, 1]);
      expect(m.said).toContain(`kept your ${DECLARATION} — the worker's version adds the check 'e2e'; a card asks whether to take it`);
      expect(m.cards[0]?.text).toContain("added this project's first checks");
      expect(m.cards[0]?.costs['leave it']).toBe('this project stays without checks; Briefy does not ask again; /checks ci adds them');
    }
  });

  it('keeps the no on "leave it", and from then on keeps first checks out with a line and no card', async () => {
    const left = await merging(E2E, { base: NO_CHECKS });
    expect([left.answered, hasNo(left.repo)]).toEqual([`${DECLARATION} · this project stays without checks; Briefy does not ask again; /checks ci adds them`, true]);
    const later = await merging(E2E, { base: NO_CHECKS, no: true });
    expect([later.ok, later.cards, later.head === later.theirs, hasNo(later.repo)]).toEqual([true, [], false, true]);
    expect(later.said).toContain('kept this project without checks, as you chose');
  });

  it('lands a first film’s render with its work and no card, a no kept or not; a render with a test asks, and its no names the film', async () => {
    const RENDER = { name: 'render', run: 'mkdir -p out && : > out/final.mp4', keeps: ['out/final.mp4'] };
    for (const no of [false, true]) {
      const m = await merging({ checks: [RENDER] }, { base: NO_CHECKS, ...(no ? { no } : {}) });
      expect([no, m.ok, m.head === m.theirs, m.cards.length, hasNo(m.repo)]).toEqual([no, true, true, 0, no]);
    }
    const both = await merging({ checks: [RENDER, UNIT] }, { base: NO_CHECKS });
    expect([both.ok, both.head === both.theirs, both.cards.length]).toEqual([true, false, 1]);
    expect(both.cards[0]?.costs['leave it']).toContain('the same file holds the build of out/final.mp4, which stays out with them');
    expect(both.said).toContain('a card asks whether to take it; the same file holds the build of out/final.mp4, which stays out with them');
  });

  it('clears the no on "take it", and the project has the checks', async () => {
    const m = await merging(E2E, { base: NO_CHECKS, word: 'take it' });
    expect([m.answered, m.head, hasNo(m.repo)]).toEqual([`${DECLARATION} · took the worker's version`, m.theirs, false]);
  });

  it('lands a /checks task typed at the terminal as before, and clears a kept no; the same line from elsewhere goes the card’s way', async () => {
    const asked = await merging(E2E, { base: NO_CHECKS, no: true, origin: { kind: 'command', ref: '/checks' } });
    expect([asked.ok, asked.head, asked.cards, hasNo(asked.repo)]).toEqual([true, asked.theirs, [], false]);
    expect(asked.said).toContain(`${DECLARATION} tightened: adds the check 'e2e'`);
    // Refused by the repo's own commit hook, nothing landed: the no stands.
    const refused = await merging(E2E, { base: NO_CHECKS, no: true, refused: true, origin: { kind: 'command', ref: '/checks' } });
    expect([refused.ok, hasNo(refused.repo)]).toEqual([false, true]);
    const sent = await merging(E2E, { base: NO_CHECKS, no: true, origin: { kind: 'command', ref: '' } });
    expect([sent.head === sent.theirs, hasNo(sent.repo)]).toEqual([false, true]);
  });

  it('asks on a card where the branch is the check file alone, a no kept or not, and lands nothing else — squash, --no-ff and rebase alike', async () => {
    for (const way of [undefined, 'merge', 'rebase'] as const) {
      const before = await merging(E2E, { base: NO_CHECKS, no: true, alone: true, ...(way === undefined ? {} : { way }) });
      expect([way, before.ok, before.cards.length, before.head === before.theirs, git(before.repo, ['status', '--porcelain'])]).toEqual([way, true, 1, false, '']);
      expect(before.said).toContain(`nothing else of feat/task-${before.id} landed`);
      expect(before.said).not.toContain('nothing to commit');
    }
  });

  // A landing that leaves the user's tree as it was lands nothing: no commit to take back, so ^Z touches nothing of theirs.
  it('lands nothing where the merge would leave the tree as it was, and its undo takes back no commit of the user’s', async () => {
    // The branch is the declaration alone, or the declaration and MINE.md as the user's branch already has it.
    for (const [way, mine] of [[undefined, 'on top'], ['merge', 'on top'], ['rebase', 'on top'], [undefined, 'same'], ['merge', 'same'], ['rebase', 'same']] as const) {
      const m = await merging(E2E, { base: NO_CHECKS, mine, alone: true, ...(way === undefined ? {} : { way }) });
      const before = git(m.repo, ['rev-parse', 'HEAD', 'HEAD^{tree}']);
      expect([way, mine, m.ok, m.cards.length, git(m.repo, ['log', '-1', '--format=%s']).trim()]).toEqual([way, mine, true, 1, 'the user’s own commit']);
      expect(m.said).toContain('no commit was made');
      const undone = await revertMerge({ store: m.store, bus: createBus() }, m.repo, m.id);
      // Its branch leaves the list as any merged task's does, its checkout given back with nothing left in it.
      expect([way, git(m.repo, ['branch', '--list', `feat/task-${m.id}`]).trim()]).toEqual([way, '']);
      expect([way, undone.ok ? undone.value : undone.error, git(m.repo, ['rev-parse', 'HEAD', 'HEAD^{tree}']) === before, git(m.repo, ['log', '--format=%s']).includes('Revert')]).toEqual([way, `task #${m.id}'s merge landed nothing, so there is nothing to undo`, true, false]);
    }
  });

  it('keeps and asks nothing where the user’s branch already holds the worker’s file, first checks or looser, and lands the rest', async () => {
    for (const [theirs, base] of [[E2E, NO_CHECKS], [{ checks: [] }, BASE]] as const) {
      for (const way of [undefined, 'merge', 'rebase'] as const) {
        const m = await merging(theirs, { base, held: true, ...(way === undefined ? {} : { way }) });
        expect([way, m.ok, m.cards.length, git(m.repo, ['show', 'HEAD:WORK.md']), m.head === m.theirs, refs(m.repo)]).toEqual([way, true, 0, 'the worker wrote this\n', true, '']);
        expect([way, m.said.includes('tightened'), m.said.includes('kept your')]).toEqual([way, false, false]);
      }
    }
  });

  it('asks the ordinary question, and keeps no no, where the project got checks before the card was answered', async () => {
    const r = await readyTask({ before: (repo) => {
      writeFileSync(join(repo, DECLARATION), text(NO_CHECKS));
      git(repo, ['add', DECLARATION]);
      git(repo, ['commit', '-q', '-m', 'none yet']);
    } });
    expect((await unattended(r, text(E2E))).ok).toBe(true);
    // Meanwhile the project gets a check of its own: the worker's file is no longer its first.
    writeFileSync(join(r.repo, DECLARATION), text({ checks: [UNIT] }));
    git(r.repo, ['commit', '-q', '-am', 'the team declares unit']);
    const start = nextStart(r, 'leave it');
    expect(await start.answered).toBe(`${DECLARATION} · kept yours; the worker's version was left`);
    expect([start.cards[0]?.text.includes('first checks'), start.cards[0]?.text.includes('never loosen it on its own'), hasNo(r.repo)]).toEqual([false, true, false]);
    await start.stop();
  });

  it('keeps no no where the project gets checks while the card is up: "leave it" is judged as the project stands when it is answered', async () => {
    const m = await merging(E2E, { base: NO_CHECKS, meanwhile: true });
    expect([m.cards[0]?.text.includes('first checks'), m.answered, hasNo(m.repo)]).toEqual([true, `${DECLARATION} · kept yours; the worker's version was left`, false]);
  });

  it('keeps no no where the card was not answered: nobody there, and the question waits in git', async () => {
    const r = await readyTask();
    expect((await unattended(r, text(E2E))).ok).toBe(true);
    expect([refs(r.repo), hasNo(r.repo)]).toEqual([`refs/briefy/declared/${r.id}`, false]);
  });
});
