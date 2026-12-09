// Pair the existing E91 artifacts; never infer baseline equivalence from a caller's self-comparison.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { BOARD_HISTORIES, boardWithin, type BoardScale } from '../e171/board.js';
import { armMemory, checkpointMemory, pairedMemory, sampledSchema, type ArmMemory, type PairedMemory, type WithMemory } from './retention-memory.js';
import { retentionCheckpointSchema, retentionDirectory, retentionInputMatches, retentionObservationSchema, type RetentionRecorder } from './retention.js';

export const RETENTION_BASELINE = '772dcc7e14bcdf1dea9e71d1483f75af019e89fc';
/** Source-pinned production candidate: review of this pin approves one immutable diff.
 * Capture configuration cannot grant approval; advancing it requires another reviewed source change. */
const APPROVAL_REVISION = '91150743517c09940b3e298de904282f2dbe40ad';
const JSON_INDENT = 2;
const revision = z.string().regex(/^[a-f\d]{40}$/u);
const digest = z.string().regex(/^[a-f\d]{64}$/u);
export const captureProvenanceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('baseline') }).strict(),
  z.object({
    kind: z.literal('patched'), baselineRevision: revision, patchRevision: revision,
    baselineDirectory: z.string().trim().min(1),
  }).strict(),
]);
type Provenance = z.infer<typeof captureProvenanceSchema>;
type GitRead = (args: readonly string[]) => string;
type ProvenanceEvidence = {
  readonly kind: Provenance['kind']; readonly baselineRevision: string; readonly baselineTree: string;
  readonly patchRevision?: string; readonly patchTree?: string; readonly approvedDiffSha256?: string;
  readonly approvalRevision?: string;
};
const PRODUCTION = ['--', '.', ':(exclude)src/evals', ':(exclude,glob)**/*.test.ts',
  ':(exclude,glob)**/*.test.tsx', ':(exclude)scripts/product-exports.mjs'];
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const changed = (read: GitRead, before: string, after: string): string =>
  read(['diff', '--name-only', '--no-renames', before, after, ...PRODUCTION]).trim();
const treeAt = (read: GitRead, ref: string): string =>
  revision.parse(read(['rev-parse', '--verify', `${ref}^{tree}`]).trim());
const productionDiff = (read: GitRead, before: string, after: string): string =>
  read(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames', before, after, ...PRODUCTION]);

export const captureProvenance = (p: Provenance, measured: string, read: GitRead): ProvenanceEvidence => {
  const baselineRevision = p.kind === 'baseline' ? measured : p.baselineRevision;
  const difference = changed(read, RETENTION_BASELINE, baselineRevision);
  if (difference !== '') throw new Error(`retention capture production code differs from its unpatched revision:\n${difference}`);
  if (p.kind === 'baseline') return { kind: p.kind, baselineRevision, baselineTree: treeAt(read, baselineRevision) };
  if (p.baselineRevision === p.patchRevision) throw new Error('retention: patched provenance needs distinct immutable revisions');
  const patch = productionDiff(read, p.baselineRevision, p.patchRevision);
  const approvedDiffSha256 = hash(productionDiff(read, RETENTION_BASELINE, APPROVAL_REVISION));
  if (patch.trim() === '' || hash(patch) !== approvedDiffSha256) {
    throw new Error('retention: production patch does not match the approved diff digest');
  }
  const extra = changed(read, p.patchRevision, measured);
  if (extra !== '') throw new Error(`retention: unapproved production changes:\n${extra}`);
  return { kind: p.kind, baselineRevision, baselineTree: treeAt(read, baselineRevision),
    patchRevision: p.patchRevision, patchTree: treeAt(read, p.patchRevision), approvedDiffSha256, approvalRevision: APPROVAL_REVISION };
};

/** Only workload fields determine equivalence; evidence paths and the arm's provenance do not. */
export const captureWorkloadHash = (configuration: {
  readonly load: { readonly seed: number; readonly tasks: number };
  readonly minutes: number; readonly warmupTurns: number; readonly betweenTurnsMs: number;
}): string => hash(JSON.stringify({
  load: { seed: configuration.load.seed, tasks: configuration.load.tasks },
  minutes: configuration.minutes, warmupTurns: configuration.warmupTurns, betweenTurnsMs: configuration.betweenTurnsMs,
}));
export const captureInstrumentation = (read: GitRead, ref: string): string =>
  hash(read(['ls-tree', '-r', ref, '--', 'src/evals/e91', 'src/evals/e171']));

const workloadSchema = z.object({
  load: z.object({ seed: z.number().int().nonnegative(), tasks: z.number().int().positive() }),
  minutes: z.number().positive(), warmupTurns: z.number().int().positive(), betweenTurnsMs: z.number().int().positive(),
  partial: z.boolean().default(false),
});
const certificateSchema = z.object({
  revision, tree: revision, clean: z.literal(true), unpatchedAgainst: z.literal(RETENTION_BASELINE),
  configurationHash: digest, instrumentationHash: digest, configuration: workloadSchema,
  provenance: z.object({ kind: z.enum(['baseline', 'patched']), baselineRevision: revision, baselineTree: revision,
    patchRevision: revision.optional(), patchTree: revision.optional(), approvedDiffSha256: digest.optional(),
    approvalRevision: revision.optional() }),
});
const hostSchema = z.object({ hostname: z.string().min(1), cpuModel: z.string(), totalMemoryBytes: z.number().int().positive() });
/** Load is read for the quiet-host judgement, never compared: two runs never see the same load. */
const loadSchema = z.object({ avg: z.number().nonnegative(), cores: z.number().int().positive() });
const runSchema = z.object({
  revision, bun: z.string(), platform: z.string(), arch: z.string(), host: hostSchema, startLoad: loadSchema,
  sampleMs: z.number().positive(), checkpointsMinutes: z.array(z.number()),
  snapshotPolicy: z.string(), ownershipPolicy: z.string(),
  workload: z.object({ certificate: certificateSchema }),
});
const recordedObservation = retentionObservationSchema.extend({ completedInput: retentionCheckpointSchema });
export const snapshotSchema = recordedObservation.extend({
  type: z.literal('snapshot'), label: z.enum(['warm', '30m', '90m', '180m', 'cleanup']),
  file: z.string(), bytes: z.number().int().positive(), at: z.number().nonnegative(),
});
const completeSchema = z.object({
  type: z.literal('complete'), fullBaseline: z.boolean(),
  completedInput: retentionCheckpointSchema, endLoad: loadSchema,
});
const observation = z.discriminatedUnion('type', [
  snapshotSchema,
  recordedObservation.extend({ type: z.literal('sample'), ...sampledSchema.shape }),
  completeSchema,
]);
const labels = ['warm', '30m', '90m', '180m', 'cleanup'] as const;
type Snapshot = z.infer<typeof snapshotSchema>;
type CapturedRun = { readonly run: z.infer<typeof runSchema>; readonly snapshots: readonly Snapshot[];
  readonly complete: z.infer<typeof completeSchema>; readonly memory: ArmMemory };
type CaptureCoverage = { readonly partial?: boolean };
type Comparison = {
  readonly partial: boolean;
  readonly boardOk: boolean;
  readonly baseline: CapturedRun['run']; readonly patched: CapturedRun['run'];
  readonly checkpoints: readonly {
    readonly label: Snapshot['label']; readonly completedInput: Snapshot['completedInput'];
    readonly baseline: Pick<Snapshot, 'at' | 'ownership'> & WithMemory; readonly patched: Pick<Snapshot, 'at' | 'ownership'> & WithMemory;
  }[];
  readonly boards: readonly BoardScale[]; readonly memory: PairedMemory;
};
const OWNER_KINDS = ['sessions', 'savedProjects', 'tasks', 'boardReads', 'peeks', 'timelineSubjects', 'timelineRows', 'transcriptRows',
  'boardReaders', 'boardEntries', 'boardAnswers', 'boardDrawn', 'orderingFolders',
  'timelineWindows', 'timelineRaw', 'timelineReads', 'timelineBuffered', 'pendingHunks', 'pendingTimelines', 'pendingTranscripts'];

const checkOwnership = (snapshots: readonly Snapshot[], coverage: CaptureCoverage): void => {
  // Historical accessors may be unavailable in a smoke; full evidence still needs every actual owner.
  for (const snapshot of snapshots) {
    if (!coverage.partial && OWNER_KINDS.some((kind) => {
      const count = snapshot.ownership.owners[kind];
      return count === undefined || count === null;
    })) {
      throw new Error('retention: capture lacks complete ownership proof; actual owner counts are missing or unavailable');
    }
  }
  // A stored pair's own cleanup reading must hold nothing; that its owners were collected is proven separately,
  // from the cleanup heap's retaining paths (retention-heap.ts captureHeap).
  const cleanup = snapshotSchema.parse(snapshots.at(-1)).ownership;
  if (Object.values(cleanup.owners).some((n) => n !== 0)
    || cleanup.payloadObjects !== 0 || cleanup.payloadStrings !== 0 || cleanup.payloadUtf8Bytes !== 0) {
    throw new Error('retention: measured owners survived memory cleanup');
  }
};

const checkSnapshots = (snapshots: readonly Snapshot[], coverage: CaptureCoverage): void => {
  const required = coverage.partial ? [...labels.slice(0, snapshots.length - 1), 'cleanup'] : labels;
  if (snapshots.length <= 1 || snapshots.length > labels.length
    || snapshots.length !== required.length || required.some((label, i) => snapshots[i]?.label !== label)) {
    throw new Error(`retention: paired capture needs ${required.join(', ')} snapshots`);
  }
  checkOwnership(snapshots, coverage);
};

const captureObservations = (text: string, kind: Provenance['kind']): z.infer<typeof observation>[] => {
  if (text.trim() === '') throw new Error('retention: capture has no observations');
  const rows = text.trim().split('\n').map((line) => observation.parse(JSON.parse(line)));
  const sequenced = rows.filter((row) => row.completedInput.through !== undefined).length;
  // Only the uniformly count-only baseline format predates sequence recording.
  if (sequenced !== rows.length && (kind !== 'baseline' || sequenced !== 0)) {
    throw new Error('retention: capture omits completed-input bus sequences');
  }
  return rows;
};

const captureRecords = async (directory: string): Promise<CapturedRun> => {
  const run = runSchema.parse(JSON.parse(await readFile(join(directory, 'run.json'), 'utf8')));
  const rows = captureObservations(await readFile(join(directory, 'samples.jsonl'), 'utf8'), run.workload.certificate.provenance.kind);
  return { run, snapshots: rows.filter((row): row is Snapshot => row.type === 'snapshot'),
    complete: completeSchema.parse(rows.at(-1)), memory: armMemory(rows) };
};

// Hash bytes as streams: authenticating a heap must not load it into the measured client.
export const artifactDigest = async (directory: string, file: string): Promise<{ file: string; bytes: number; sha256: string }> => {
  const input = createReadStream(join(directory, file)), sha256 = createHash('sha256');
  await pipeline(input, sha256);
  return { file, bytes: input.bytesRead, sha256: sha256.digest('hex') };
};
const captureManifest = async (directory: string, capture: CapturedRun) => ({
  version: 1, finalized: true, certificate: capture.run.workload.certificate,
  checkpoints: capture.snapshots.map(({ label, completedInput }) => ({ label, completedInput })),
  completedInput: capture.complete.completedInput,
  files: await Promise.all(['run.json', 'samples.jsonl', 'journey.jsonl',
    ...capture.snapshots.map(({ label }) => `${label}.heapsnapshot`), 'board.json'].map((file) => artifactDigest(directory, file))),
});

const verifyManifest = async (directory: string, capture: CapturedRun): Promise<void> => {
  const manifest: unknown = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(await captureManifest(directory, capture))) {
    throw new Error('retention: capture manifest does not match finalized artifacts');
  }
};

const readCapture = async (raw: string, coverage: CaptureCoverage): Promise<CapturedRun> => {
  const partial = coverage.partial === true, directory = retentionDirectory(raw);
  const capture = await captureRecords(directory);
  const { run, snapshots, complete } = capture;
  const configuration = run.workload.certificate.configuration;
  if (configuration.partial !== partial) {
    throw new Error('retention: partial evidence requires an explicitly partial pair and cannot satisfy three-hour acceptance');
  }
  if (run.workload.certificate.configurationHash !== captureWorkloadHash(run.workload.certificate.configuration)) {
    throw new Error('retention: recorded workload differs from its configuration hash');
  }
  checkSnapshots(snapshots, coverage);
  for (const snapshot of snapshots) {
    if (snapshot.file !== `${snapshot.label}.heapsnapshot`) throw new Error('retention: invalid snapshot path');
    if ((await stat(join(directory, snapshot.file))).size !== snapshot.bytes) throw new Error('retention: snapshot size changed');
  }
  if (!partial && !complete.fullBaseline) throw new Error('retention: paired capture needs a complete three-hour run');
  if (JSON.stringify(complete.completedInput) !== JSON.stringify(snapshots.at(-1)?.completedInput)) {
    throw new Error('retention: cleanup differs from the final completed input');
  }
  await verifyManifest(directory, capture);
  return capture;
};

type PairedArm = { readonly instrumentationHash: string; readonly host: z.infer<typeof hostSchema> };
/** Both arms run one frozen eval tree on one machine: a different recorder, driver or host measures something other than the production patch. */
const samePairedArm = (run: CapturedRun['run'], expected: PairedArm): void => {
  if (run.workload.certificate.instrumentationHash !== expected.instrumentationHash) throw new Error('retention: paired arms ran different instrumentation');
  if (JSON.stringify(run.host) !== JSON.stringify(hostSchema.parse(expected.host))) throw new Error('retention: paired arms ran on different hosts');
};

/** Validate the independent baseline before starting an expensive patched drive. */
export const baselineCapture = async (p: Extract<Provenance, { kind: 'patched' }>, expected: PairedArm & {
  readonly configurationHash: string;
  readonly partial?: boolean;
}, read: GitRead): Promise<CapturedRun> => {
  const baseline = await readCapture(p.baselineDirectory, expected);
  const certificate = baseline.run.workload.certificate;
  if (certificate.provenance.kind !== 'baseline' || certificate.revision !== p.baselineRevision
    || baseline.run.revision !== p.baselineRevision || certificate.tree !== treeAt(read, p.baselineRevision)
    || certificate.provenance.baselineRevision !== p.baselineRevision || certificate.provenance.baselineTree !== certificate.tree) {
    throw new Error('retention: baseline evidence does not identify the pinned baseline revision and tree');
  }
  if (certificate.configurationHash !== expected.configurationHash) throw new Error('retention: paired workload configurations differ');
  // Each arm attests its own immutable source, and the two sources must list one eval tree.
  if (certificate.instrumentationHash !== captureInstrumentation(read, p.baselineRevision)) {
    throw new Error('retention: baseline capture instrumentation differs from its revision');
  }
  samePairedArm(baseline.run, expected);
  return baseline;
};

const measured = z.number().nonnegative();
const summary = z.object({ n: z.number().int().positive(), min: measured, p50: measured, p95: measured, max: measured });
const switches = z.object({ worker: z.boolean(), next: summary, previous: summary, click: summary });
const boardSchema = z.object({ ok: z.boolean(), readings: z.array(z.object({
  tasks: z.number().int().positive(), down: summary, row: summary, wheel: summary, selection: summary, project: summary,
  tabs: z.array(switches), calls: z.array(z.string()),
})) });
const BOARD_FAILED = 'retention: E171 board verdict failed after memory cleanup';
/** Refuse unusable distributions; a failed verdict is still measured evidence for the caller to save. */
const boardDistributions = (raw: unknown): BoardScale => {
  const board = boardSchema.parse(raw);
  if (board.readings.length !== BOARD_HISTORIES.length || board.readings.some((r, i) => r.tasks !== BOARD_HISTORIES[i])) {
    throw new Error('retention: board distributions are missing required task sizes');
  }
  return board;
};
const boardPassed = (board: BoardScale): boolean => {
  const [first, middle, last] = board.readings;
  return board.ok && first !== undefined && middle !== undefined && last !== undefined
    && boardWithin(first, middle) && boardWithin(middle, last);
};
const boardsWithin = ([before, after]: readonly BoardScale[]): boolean =>
  before !== undefined && (after?.readings.every((reading) => {
    const baseline = before.readings.find(({ tasks }) => tasks === reading.tasks);
    return baseline !== undefined && boardWithin(baseline, reading);
  }) ?? false);
/** Save the verdict and both distributions before either arm's or the pair's board failure reaches the caller. */
const savedComparison = async (directory: string, { partial, ...pair }: Omit<Comparison, 'boardOk'>): Promise<Comparison> => {
  const armsPassed = pair.boards.every(boardPassed);
  const result = { partial, boardOk: armsPassed && boardsWithin(pair.boards), ...pair };
  await writeFile(join(directory, 'comparison.json'), `${JSON.stringify(result, null, JSON_INDENT)}\n`);
  if (!armsPassed) throw new Error(BOARD_FAILED);
  if (!result.boardOk) throw new Error('retention: patched board p50/p95 regression against baseline');
  return result;
};

/** Persist the verdict even when the board gate fails, so callers have the measured distributions. */
const captureBoard = async (directory: string, measure: () => Promise<BoardScale>): Promise<void> => {
  const board = await measure();
  await writeFile(join(directory, 'board.json'), `${JSON.stringify(board, null, JSON_INDENT)}\n`);
  const manifest = await captureManifest(directory, await captureRecords(directory));
  await writeFile(join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, JSON_INDENT)}\n`, { flag: 'wx' });
  if (!boardPassed(boardDistributions(board))) throw new Error(BOARD_FAILED);
};

/** Let the capture stack and its measured client die before the final heap and the board workload. */
export const captureWithCleanup = async (
  directory: string, run: (recordAt: (recorder: RetentionRecorder) => void) => Promise<void>, measure: () => Promise<BoardScale>,
): Promise<void> => {
  const evidence: { recorder: RetentionRecorder | null } = { recorder: null };
  try { await run((recorder) => { evidence.recorder = recorder; }); }
  finally { await evidence.recorder?.stop(); }
  await captureBoard(directory, measure);
};

export const compareCapture = async (o: {
  readonly directory: string;
  readonly provenance: Extract<Provenance, { kind: 'patched' }>;
  readonly workloadHash: string;
  readonly partial?: boolean;
}, read: GitRead): Promise<Comparison> => {
  const partial = o.partial === true;
  const after = await readCapture(o.directory, o);
  const certificate = after.run.workload.certificate;
  const before = await baselineCapture(o.provenance, { ...certificate, host: after.run.host, partial }, read);
  const approved = captureProvenance(o.provenance, after.run.revision, read);
  if (certificate.revision !== after.run.revision || certificate.tree !== treeAt(read, after.run.revision)
    || JSON.stringify(certificate.provenance) !== JSON.stringify(approved)) {
    throw new Error('retention: patched evidence differs from its approved provenance');
  }
  if (after.run.workload.certificate.configurationHash !== o.workloadHash) throw new Error('retention: paired workload configurations differ');
  if (certificate.instrumentationHash !== captureInstrumentation(read, certificate.revision)) {
    throw new Error('retention: paired capture instrumentation differs');
  }
  for (const field of ['bun', 'platform', 'arch', 'sampleMs', 'snapshotPolicy', 'ownershipPolicy', 'checkpointsMinutes'] as const) {
    if (JSON.stringify(before.run[field]) !== JSON.stringify(after.run[field])) throw new Error(`retention: paired runtime/policy differs: ${field}`);
  }
  if (before.snapshots.length !== after.snapshots.length) throw new Error('retention: paired snapshot checkpoints differ');
  const checkpoints = before.snapshots.map((baseline, i) => {
    const patched = snapshotSchema.parse(after.snapshots[i]);
    if (!retentionInputMatches(patched.completedInput, baseline.completedInput)) {
      throw new Error(`retention: completed-input checkpoint differs: ${baseline.label}`);
    }
    return { label: baseline.label, completedInput: baseline.completedInput,
      baseline: { at: baseline.at, ownership: baseline.ownership, memory: checkpointMemory(before.memory, i) },
      patched: { at: patched.at, ownership: patched.ownership, memory: checkpointMemory(after.memory, i) } };
  });
  const boards = await Promise.all([o.provenance.baselineDirectory, o.directory].map(async (directory) =>
    boardDistributions(JSON.parse(await readFile(join(retentionDirectory(directory), 'board.json'), 'utf8')))));
  return savedComparison(o.directory, { partial, baseline: before.run, patched: after.run, checkpoints, boards, memory: pairedMemory(before, after) });
};
