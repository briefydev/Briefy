// The ratchet on `.briefy.json` (the owner, 2026-09-25): a worker may tighten the repo's declaration, never loosen
// it on its own. The comparison is one function, read here field by field in both directions; the merge is read on
// a real repo, every way it lands, with what the checkout holds afterwards as the claim.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { DECLARATION, type Declaration } from './checks.js';
import { ratchetOf } from './declared-ratchet.js';
import { createCurator } from '../memory/curator.js';
import { createPrRoad } from './pr-auto.js';
import { mergeTask } from './results.js';
import { answering, board, git, readyTask, type Card } from './task-fixture.js';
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

  it('reads a refusal or a question added as tighter; a rule removed, "never ask me" or a lift added, as looser', () => {
    expect(ratchetOf(declared(), declared({ ask: [MAIN, 'ask me before deploy to production'] })).tighter).toEqual(["adds the rule 'ask me before deploy to production'"]);
    expect(ratchetOf(declared(), declared({ ask: [] })).looser).toEqual([`removes the rule '${MAIN}'`]);
    expect(ratchetOf(declared(), declared({ ask: [MAIN, 'never ask me', 'pushing to origin is fine'] }))).toEqual({ tighter: [], looser: ["adds 'never ask me', which holds nothing back", "adds 'pushing to origin is fine', which holds nothing back"] });
  });

  it('reads a limit lowered as tighter and one raised as looser — from the default where the file leaves it out', () => {
    expect(ratchetOf(declared({ limits: { queued: 8 } }), declared({ limits: { queued: 4 } })).tighter).toEqual(['lowers queued from 8 to 4']);
    expect(ratchetOf(declared(), declared({ limits: { queued: DEFAULT_LIMITS.queued + 1 } })).looser).toEqual([`raises queued from ${String(DEFAULT_LIMITS.queued)} to ${String(DEFAULT_LIMITS.queued + 1)}`]);
    expect(ratchetOf(declared({ limits: { here: 1 } }), declared()).looser).toEqual([`raises here from 1 to ${String(DEFAULT_LIMITS.here)}`]);
  });

  it('reads any change of policy, merge or attribution as looser: the team’s words have no tighter way', () => {
    expect(ratchetOf(declared({ merge: 'squash' }), declared({ merge: 'rebase', policy: 'light', attribution: 'model' })).looser).toEqual(['changes policy from (unset) to light', 'changes merge from squash to rebase', 'changes attribution from (unset) to model']);
  });

  it('reads a declaration that does not read, on either side, as looser — and nothing moved as nothing', () => {
    expect(ratchetOf(declared(), 'malformed').looser).toEqual([`leaves ${DECLARATION} unreadable`]);
    expect(ratchetOf('malformed', declared()).looser).toEqual([`replaces a ${DECLARATION} that did not read`]);
    expect(ratchetOf(declared({ limits: { queued: 4 } }), declared({ limits: { queued: 4 } }))).toEqual({ tighter: [], looser: [] });
  });
});

const BASE = { checks: [], ask: [MAIN] };
const text = (o: object): string => `${JSON.stringify(o, null, 2)}\n`;

type Merged = { readonly repo: string; readonly id: string; readonly ok: boolean; readonly said: string; readonly cards: readonly Card[]; readonly answered: string; readonly head: string; readonly theirs: string };

/** The next `declared` line the bus carries: what the card's answer did. */
const nextDeclared = (bus: EventBus): Promise<string> =>
  new Promise((resolve) => {
    bus.subscribe((e) => {
      if (e.type === 'task.alert' && e.kind === 'declared') resolve(e.detail);
    });
  });

/** A task whose worker rewrote the declaration as `theirs`, merged the way `way` names, its card answered `word`. */
const merging = async (theirs: object, o: { readonly word?: string; readonly way?: 'merge' | 'rebase'; readonly auto?: true } = {}): Promise<Merged> => {
  const way = o.way === undefined ? {} : { merge: o.way };
  const r = await readyTask({ before: (repo) => {
    writeFileSync(join(repo, DECLARATION), text({ ...BASE, ...way }));
    git(repo, ['commit', '-q', '-am', 'the team’s declaration']);
  } });
  writeFileSync(join(r.path, DECLARATION), text({ ...BASE, ...way, ...theirs }));
  git(r.path, ['commit', '-q', '-am', 'the worker edits the declaration']);
  const { asker, bus, cards } = answering(o.word ?? 'leave it');
  const answered = nextDeclared(bus);
  const done = await mergeTask({ store: r.store, bus, asker }, r.repo, r.id, { auto: o.auto === true });
  const said = done.ok ? done.value : done.error;
  return { repo: r.repo, id: r.id, ok: done.ok && board(r.store, r.id)?.state === 'merged', said, cards, answered: said.includes('a card asks') || o.auto === true ? await answered : '', head: git(r.repo, ['show', `HEAD:${DECLARATION}`]), theirs: text({ ...BASE, ...way, ...theirs }) };
};

const refs = (repo: string): string => git(repo, ['for-each-ref', '--format=%(refname)', 'refs/briefy/declared/']).trim();

describe('a merge whose branch moved the declaration', () => {
  it('lands a tightening with the work, silently, and the merge line names it', async () => {
    const m = await merging({ checks: [{ name: 'e2e', run: 'true' }] });
    expect([m.ok, m.head, m.cards]).toEqual([true, m.theirs, []]);
    expect(m.said).toContain(`${DECLARATION} tightened: adds the check 'e2e'`);
    // On full-auto nobody reads the merge's own line, so the room says it.
    expect((await merging({ checks: [{ name: 'e2e', run: 'true' }] }, { auto: true })).answered).toBe(`${DECLARATION} tightened: adds the check 'e2e'`);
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
    writeFileSync(join(r.path, DECLARATION), text({ checks: [], merge: 'rebase' }));
    git(r.path, ['commit', '-q', '-am', 'the worker changes how branches land']);
    // Merged with nobody attached: the card could not go up, and the question is kept all the same.
    const unattended = await mergeTask({ bus: createBus(), store: r.store }, r.repo, r.id);
    expect([unattended.ok, refs(r.repo)], unattended.ok ? '' : unattended.error).toEqual([true, `refs/briefy/declared/${r.id}`]);
    const { asker, bus, cards } = answering('take it');
    const answered = nextDeclared(bus);
    // The next start: the merge road is where a repo's boot builds its merging, and it asks what merges left.
    const road = createPrRoad({ store: r.store, bus, asker, curator: createCurator(r.store, bus, r.repo), cwd: r.repo, repo: r.repo, dial: () => 'full-auto', auto: () => true, start: () => undefined, everyMs: 3_600_000 });
    expect(await answered).toBe(`${DECLARATION} · took the worker's version`);
    expect([cards[0]?.text.includes('changes merge from (unset) to rebase'), refs(r.repo), git(r.repo, ['show', `HEAD:${DECLARATION}`])]).toEqual([true, '', text({ checks: [], merge: 'rebase' })]);
    await road.stop();
  });
});
