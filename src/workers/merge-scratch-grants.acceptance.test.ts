// Dependable, part 10: the permission judge parked 202 worker calls "(unknown: it reaches past the worktree)" — 50 of
// them on 2026-10-28, the last at 15:41 — and the leash then paused 28 tasks "3 judge blocks in a row: it is fighting
// a rule, not writing code", each waiting for a person's /resume. A worker's own scratch is named to a card two ways,
// and one card has to read both of them: the grants the worker's jail carries (`jail.ts` Jail.scratch, Jail.goalFiles),
// which the daemon's own environment is no substitute for, and the scratch Briefy maps for this checkout
// (`scratch.ts scratchOf`), which lives under Briefy's hidden home. These cases hold both, so neither can be lost.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { machineGate } from '../harness/gate-fixture.js';
import { rulingUnder } from '../harness/modes.js';
import type { PermissionRequest, SpawnOptions, WorkerRef } from './adapter.js';
import { rawSpawn } from './fixture.js';
import { unjailed } from './jail.js';
import { type PreTool, preToolVerdict } from './pty-worker.js';
import { callRawTool } from './raw-tools.js';
import { scratchOf } from './scratch.js';

/** A worker's checkout, as Briefy lays them out: `scratchOf` maps its scratch off this path alone. */
const WORKER = join(paths.worktrees, 'briefy-acceptance', 'briefy', 'slot-10');
/** The daemon's own temporary folder, which is nothing a worker was granted. */
const DAEMON_TMP = join(paths.home, 'acceptance-daemon-tmp');

const SCRATCH_FILE = "one file in the jail's scratch";
const OUTSIDE_FILE = 'a file OUTSIDE the worktree';
const OWN_HOME_FILE = "one file in this worker's own home";

type Cards = PermissionRequest[];

/** The worker in `WORKER`, with every card it raises kept and denied, so nothing is written. */
const recorded = (): { readonly base: SpawnOptions; readonly cards: Cards } => {
  const cards: Cards = [];
  return { base: rawSpawn({ cwd: WORKER, onPermission: (req) => { cards.push(req); return Promise.resolve('deny'); } }), cards };
};

/** The grants a worker's jail was built with, as its own tools see them. */
const spawnedWith = (scratch: string, goalFiles: string): { readonly o: SpawnOptions; readonly cards: Cards } => {
  const { base, cards } = recorded();
  return { o: { ...base, jail: { ...unjailed(), scratch, goalFiles } }, cards };
};

/** What the card for a write to `path` says, through the tools Briefy's own API worker is given. */
const wrote = async (o: SpawnOptions, path: string): Promise<void> => { await callRawTool(o, 'write_file', { path, content: '' }); };

/** The same worker at its own terminal, where its vendor home is the parent of its facts folder. */
const atTheTerminal = (scratch: string, vendorHome: string): { readonly o: PreTool; readonly cards: Cards } => {
  const { base, cards } = recorded();
  const o: PreTool = {
    ...base,
    jail: { ...unjailed(), scratch, goalFiles: join(paths.home, 'acceptance-goals', 'g7') },
    factsDir: join(vendorHome, 'facts'),
    reportPath: join(WORKER, 'report.json'),
    reporting: new Set<string>(),
    asksDeveloper: new Map<string, string>(),
  };
  return { o, cards };
};

const hooked = async (o: PreTool, path: string): Promise<void> => {
  await preToolVerdict(o, { hook_event_name: 'PreToolUse', transcript_path: '', tool_name: 'Write', tool_input: { file_path: path } });
};

describe("a worker's own scratch, however Briefy named it to the card", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  // Done when: no worker is parked for touching its own scratch or an input Briefy itself told it to read.
  it("reads the grants its jail carries and the scratch Briefy mapped for its checkout as the worker's own", async () => {
    vi.stubEnv('TMPDIR', DAEMON_TMP);
    const granted = join(paths.home, 'acceptance-scratch', 'slot-10');
    const goalFiles = join(paths.home, 'acceptance-goals', 'g7');
    const mapped = scratchOf(WORKER).dir;
    const { o, cards } = spawnedWith(granted, goalFiles);
    for (const path of [join(granted, 'vitest.log'), join(goalFiles, 'red-lines.txt'), join(mapped, 'probe.txt')]) await wrote(o, path);
    expect(cards.map((c) => [c.blastRadius, c.reversible, rulingUnder('full-auto', 'implement', c).verdict])).toEqual([
      [SCRATCH_FILE, true, 'allow'],
      [SCRATCH_FILE, true, 'allow'],
      [SCRATCH_FILE, true, 'allow'],
    ]);
  });

  // Done when: the evidence — the judge's 202 parks "(unknown: it reaches past the worktree)" and the leash's 28
  // pauses at "3 judge blocks in a row" — is closed. With no model half wired the judge answers `unknown`, which is
  // exactly the park that was counted; a call it never reaches counts no block, so the leash never pauses the task.
  it('is never parked "unknown — it reaches past the worktree", so the leash counts no judge block', async () => {
    vi.stubEnv('TMPDIR', DAEMON_TMP);
    const granted = join(paths.home, 'acceptance-scratch', 'slot-11');
    const { o, cards } = atTheTerminal(granted, join(paths.home, 'acceptance-vendor', 'slot-11'));
    await hooked(o, join(granted, 'vitest.log'));
    const [card] = cards;
    if (card === undefined) throw new Error('the terminal front raised no card for the write');
    const ref: WorkerRef = { workerId: 'w-acceptance-11', taskId: null, mode: 'implement' };
    const gate = machineGate('full-auto');
    expect(await gate.ask('/acceptance-repo', ref, card)).toBe('allow');
    expect(gate.cards()).toEqual([]);
  });

  // Done when: the new path validates its input and refuses what it cannot use. A grant that is not an absolute path
  // names no place on this disk, so it opens nothing: resolving it against the daemon would hand a worker whatever
  // sits beside Briefy's home.
  it('takes an absolute grant and refuses a relative one, which opens nothing under Briefy home', async () => {
    vi.stubEnv('TMPDIR', DAEMON_TMP);
    const granted = join(paths.home, 'acceptance-scratch', 'slot-12');
    const { o, cards } = spawnedWith(granted, 'acceptance-goals/g8');
    await wrote(o, join(granted, 'vitest.log'));
    await wrote(o, join(paths.home, 'acceptance-goals', 'g8', 'red-lines.txt'));
    expect(cards.map((c) => c.blastRadius)).toEqual([SCRATCH_FILE, OUTSIDE_FILE]);
  });

  // Done when: a value crossing the new boundary carries a type. The card is told two different things about one
  // worker — the private vendor home it owns, and the scratch its jail granted it — and each keeps its own meaning:
  // a boundary that read them as one untyped bag would lose the home's row ("#49, the one card no dial lifts").
  it("keeps the worker's own vendor home its own while the card carries its jail's grants", async () => {
    vi.stubEnv('TMPDIR', DAEMON_TMP);
    const granted = join(paths.home, 'acceptance-scratch', 'slot-13');
    const vendorHome = join(paths.home, 'acceptance-vendor', 'slot-13');
    const { o, cards } = atTheTerminal(granted, vendorHome);
    await hooked(o, join(vendorHome, 'sessions', 'a.json'));
    await hooked(o, join(granted, 'vitest.log'));
    await hooked(o, join(paths.home, 'briefy.sqlite'));
    expect(cards.map((c) => c.blastRadius)).toEqual([OWN_HOME_FILE, SCRATCH_FILE, OUTSIDE_FILE]);
  });
});
