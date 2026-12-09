// E159 — the capture oracle (rooms P2, task row 6; the rooms reference's "Capture oracle"). Each installed vendor CLI
// is recorded as its room sees it (`room-capture.ts`: the real door, the jail with no network, a throwaway home, a walk
// of keys that calls no model), then replayed into Briefy's terminal and a reference one and compared at every step
// (`oracle.ts`). A version with no capture kept has its capture written beside the others, for every check to replay
// from then on (`captures.ts`). On demand, in the vendor set: it needs the CLIs installed, and no login.
import { captures, keep } from '../../workers/captures.js';
import { CAPTURED_CLIS, recordRoom, type CapturedCli } from '../../workers/room-capture.js';
import { caseGroup, held, OK_COLUMN, runEval, spawnBase, type Checks } from '../kit.js';
import { write } from '../runner.js';
import { differences } from './oracle.js';

/** Differences said out loud per CLI; the rest are counted. */
const SAID = 12;
/** Steps a walk that reached the prompt has at least: its start, then keys. */
const WALKED_STEPS = 3;

const recorded = async (cli: CapturedCli): Promise<Checks & { readonly ok: boolean }> => {
  const capture = await recordRoom(cli, spawnBase);
  if (!capture.ok) return held([[`${cli} recorded through its room: ${capture.error}`, false]]);
  const c = capture.value;
  const apart = await differences(c);
  for (const line of apart.slice(0, SAID)) write(`    ${line}`);
  if (!captures().some((k) => k.cli === c.cli && k.version === c.version)) write(`    ${c.cli} ${c.version} is new: its capture is kept at ${keep(c)}`);
  return held([
    [`${cli} ${c.version} recorded through its room, from its prompt: ${String(c.steps.length)} steps`, c.steps.length >= WALKED_STEPS],
    [`${cli} ${c.version} drawn as the reference draws it at every step: ${String(apart.length)} differences`, apart.length === 0],
  ]);
};

const CASES = CAPTURED_CLIS.map((cli, at) => [`e159-cli-${String(at + 1)}`, () => recorded(cli)] as const);

await runEval<Checks>({
  id: 'e159',
  casesPath: 'src/evals/sets/e159.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: each installed CLI, recorded through its own room with no model called, is drawn by Briefy as the reference draws it at every step · a new version is kept for the checks to replay',
  run: async () => [await caseGroup('e159', 'capture-oracle', CASES)],
});
