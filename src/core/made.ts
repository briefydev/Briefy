// **What a task made: one record, and the only words for it** (the owner, 2026-11-29: "we cant keep on fixing always, so
// try to understand root cause and fix it permanently"). A file a check kept was read and worded by each surface its own
// way — the reviewer's brief, the pick card, the screen's report — and the chat's two inputs read none of it: asked to
// open the film the board showed kept, the chat said it had never been kept (2026-11-29). So this is the one reading of
// what a task made, pure over the task's own events, so the daemon (`store.events`) and a client (the events it holds)
// say the same thing; and every word a made file is said in. The facts are written where they are made (`harness/kept.ts`,
// `harness/kept-saved.ts`, `harness/verify.ts`, `harness/receipts.ts`, and what the store's sweep let go,
// `harness/kept-retention.ts`); no other module reads a check's kept list or a `task.saved` itself (`made-rule.test.ts`).
import type { KeptFile, Stamped } from './events.js';
import { fileSize, plural, secondsSaid, soundSaid } from './words.js';

/** The events a task's record is read off: its verdicts, its saves, its take and its undo, and what Briefy's store let go. */
export const MADE_TYPES: readonly Stamped['type'][] = ['task.verified', 'task.saved', 'task.merged', 'task.reverted', 'task.unkept'];
/** **How long Briefy's store keeps a file once no task needs it**: what its sweep holds (`harness/kept-retention.ts`) and
 *  what a save's news says of it, in days. */
export const KEPT_DAYS = 30;

type Verified = Extract<Stamped, { type: 'task.verified' }>;
export type Saved = Extract<Stamped, { type: 'task.saved' }>;
/** One save's news, as it is said or as it is about to be. */
type News = { readonly taskId: string; readonly folder: string; readonly files: readonly Saved['files'][number][] };
type Facts = NonNullable<KeptFile['facts']>;
type MadeKind = 'film' | 'workbook' | 'deck' | 'pdf' | 'file';
/** One file a task made, as everything knows it. `copy` and `sheet` are under Briefy's home (`artifacts/…`), never this
 *  machine's path, and null where `unkept`: Briefy's store let its copy go (`task.unkept`) since a verdict last kept it;
 *  `drafts` and `final` are in the person's project (`Exports/…`); `unsaved` is why its newest save wrote nothing — `gone`
 *  where that save found Briefy's own copy gone or changed too. `fresh`: a draft of it was saved new by this task, where
 *  the folder did not hold its bytes already — an earlier task's film that this task's checks made again is not.
 *  `added` and `again`: what the task's own work says of it (`workOf`) — `added`, that a check of the task's own made it. */
export type MadeFile = {
  readonly path: string; readonly kind: MadeKind; readonly bytes: number; readonly sha256: string; readonly facts?: Facts;
  readonly copy: string | null; readonly sheet: string | null; readonly unkept: boolean;
  readonly drafts: readonly string[]; readonly final: string | null; readonly fresh: boolean; readonly added: boolean; readonly again: boolean;
  readonly unsaved: { readonly why: string; readonly gone: boolean } | null;
};
/** `taken`: its work is merged and not undone. `folder`: the project folder's own name, where a save said it. */
export type Made = { readonly taskId: string; readonly files: readonly MadeFile[]; readonly taken: boolean; readonly folder: string };

/** Why a take keeps nothing as final, where the version it landed was never checked on its own (`harness/kept-saved.ts`):
 *  bare where no draft of it reached the person's folder, which then has none to point at. */
export const NOT_CHECKED_ALONE = 'the version that landed was not checked by itself, so it was not kept as final';
export const NOT_CHECKED = `${NOT_CHECKED_ALONE} — its drafts stay in Exports/Drafts`;
/** Why a task finished before Briefy wrote which commit each completion checked (2026-11-09) keeps nothing as final. */
export const NO_CHECKED_COMMIT = 'Briefy has no record of which commit its checks ran on, so it was not kept as final';
/** Why a fix carried onto its task's branch is no version of the task's: its completion checked another commit. */
export const CARRIED_UNCHECKED = 'the version its branch holds now was not checked by itself';
/** Why a version accepted over a red check is saved nowhere. */
export const CHECKS_RED = 'its checks did not all pass';

const FILM = /\.(?:mp4|mov|m4v|webm|mkv|avi)$/iu;
const BOOK = /\.(?:xlsx|xlsm|xls|ods|csv)$/iu;
const DECK = /\.(?:pptx|key|odp)$/iu;
const PDF = /\.pdf$/iu;
const byName = (path: string): MadeKind => (FILM.test(path) ? 'film' : BOOK.test(path) ? 'workbook' : DECK.test(path) ? 'deck' : PDF.test(path) ? 'pdf' : 'file');
/** What a file is: by what Briefy measured of it, else by its name. */
const kindOf = (f: Pick<KeptFile, 'path' | 'facts'>): MadeKind => {
  const { facts } = f;
  if (facts === undefined) return byName(f.path);
  return 'sheets' in facts ? 'workbook' : 'slides' in facts ? 'deck' : 'pages' in facts ? 'pdf' : 'film';
};
const KIND: Readonly<Record<MadeKind, string>> = { film: 'film', workbook: 'workbook', deck: 'deck', pdf: 'PDF', file: 'file' };

/** A verdict's checks, as the record reads them: whether each passed, and what it kept. */
type Rows = readonly { readonly ok: boolean; readonly kept?: readonly KeptFile[] | undefined }[];
/** **What a verdict's passing checks kept, each file once by its path and bytes**: the project's checks' (`checks`) and the
 *  task's own (`own`, `harness/verify.ts Verification`). A new film that the project's render and a check of the task's
 *  own both kept is one film: saved twice, the second save found the first's copy there and the offer said no new film
 *  was made (the read of the second build). What a save copies (`harness/kept-saved.ts saveDraft`). */
export const keptOnce = (v: { readonly checks: Rows; readonly own?: Rows | undefined }): readonly KeptFile[] => {
  const files = [...v.checks, ...(v.own ?? [])].flatMap((c) => (c.ok ? c.kept ?? [] : []));
  return files.filter((f, i) => files.findIndex((g) => g.path === f.path && g.sha256 === f.sha256) === i);
};
/** The files a verdict's passing checks kept, where it passed. */
const keptBy = (v: Verified): readonly KeptFile[] => (v.passed ? keptOnce(v) : []);
const ownOf = (events: readonly Stamped[], ids: ReadonlySet<string>): readonly Stamped[] => events.filter((e) => 'taskId' in e && e.taskId !== undefined && ids.has(e.taskId));
/** The version the record speaks of: the newest of what a take kept as final, a draft, and a passing verdict that kept
 *  files — so new work after an undone take is the version said (a task finished before drafts has only the verdict). */
const versionOf = (own: readonly Stamped[]): readonly KeptFile[] => {
  const newest = own.findLast((e) => (e.type === 'task.saved' && e.files.length > 0) || (e.type === 'task.verified' && keptBy(e).length > 0));
  return newest === undefined ? [] : newest.type === 'task.saved' ? newest.files : newest.type === 'task.verified' ? keptBy(newest) : [];
};
/** Whether Briefy's store let a file's copy go since a verdict of the record last kept it (`task.unkept`, written by
 *  `harness/kept-retention.ts`), over the record's events oldest first: bytes a later verdict kept again are back. */
const unkeptIn = (own: readonly Stamped[], sha256: string): boolean => {
  // A save that found Briefy's copy gone says so too, where no word of the sweep's reached the record (the read of the
  // fix round: the board said both "gone from its store" and "Briefy's copy: artifacts/…").
  const goneBy = (e: Stamped): boolean => (e.type === 'task.unkept' && e.fingerprints.includes(sha256)) || (isSaved(e) && e.files.some((f) => f.sha256 === sha256 && f.saved === null && f.gone === true));
  const last = own.findLast((e) => goneBy(e) || (e.type === 'task.verified' && keptBy(e).some((f) => f.sha256 === sha256)));
  return last !== undefined && goneBy(last);
};
/** **What the task's own work says of a file it made**, off its own verdicts. `added`: a passing check its own
 *  `.briefy.json` added beside the project's (`own`, `harness/verify.ts Verification`) kept these very bytes — by its
 *  bytes, since the project's render may write the old Reel to the very path the task's own check writes the new Short
 *  to (the read of the second build: the old Reel led again). Its path counts only for bytes no check of this task kept:
 *  a later version of the new work, a fix's carried onto the task. `again`: every draft of it this task saved found these
 *  very bytes in the folder already (`fresh` is not), and the task's own checks made them — an earlier task's film made
 *  again, never a fix's new one that was carried (`harness/kept-saved.ts carriedDraft` writes those as already there). */
const workOf = (file: KeptFile, own: readonly Stamped[], drafts: { readonly saved: boolean; readonly fresh: boolean }): Pick<MadeFile, 'added' | 'again'> => {
  const verdicts = own.filter((e): e is Verified => e.type === 'task.verified');
  const keptHere = verdicts.flatMap((v) => keptOnce(v)).some((f) => f.sha256 === file.sha256), theirs = verdicts.flatMap((v) => keptOnce({ checks: v.own ?? [] }));
  return { added: theirs.some((f) => f.sha256 === file.sha256) || (!keptHere && theirs.some((f) => f.path === file.path)), again: drafts.saved && !drafts.fresh && keptHere };
};
/** `all`: every event of the task, a take's final undone among them — what its store copy's fate is read off. */
const fileOf = (file: KeptFile, own: readonly Stamped[], all: readonly Stamped[] = own): MadeFile => {
  const mine = own.flatMap((e) => (e.type === 'task.saved' ? e.files.filter((f) => f.sha256 === file.sha256) : []));
  const newest = mine.at(-1), unkept = unkeptIn(all, file.sha256);
  const drafts = [...new Set(mine.flatMap((f) => (f.as === 'draft' && f.saved !== null ? [f.saved] : [])))], fresh = mine.some((f) => f.as === 'draft' && f.saved !== null && f.already !== true);
  return {
    path: file.path, kind: kindOf(file), bytes: file.bytes, sha256: file.sha256, ...(file.facts === undefined ? {} : { facts: file.facts }),
    ...(unkept ? { copy: null, sheet: null } : { copy: file.at ?? null, sheet: file.sheet ?? null }), unkept,
    drafts, fresh, ...workOf(file, own, { saved: drafts.length > 0, fresh }),
    final: mine.findLast((f) => f.as === 'final' && f.saved !== null)?.saved ?? null,
    unsaved: newest?.saved !== null ? null : { why: newest.why, gone: newest.gone === true },
  };
};

/** **What a task made**, read off its own events (any order, any other task's among them): its files, each with what
 *  Briefy measured, where Briefy's copy is, and where the person's copies are. The version said is the one its branch
 *  holds: a fix carried onto that branch is written on the task as it is carried (`harness/kept-saved.ts carriedDraft`),
 *  and a fix that stayed off it is never the task's (the second review of PR #513: the offer named a fix's draft the take
 *  then did not keep). A take that was undone keeps nothing as final: its final is no part of the record, and the newest
 *  work after it is the version said. */
export const madeBy = (events: readonly Stamped[], taskId: string): Made => {
  const mine = ownOf(events, new Set([taskId])).toSorted((a, b) => a.seq - b.seq);
  const last = mine.findLast((e) => e.type === 'task.merged' || e.type === 'task.reverted');
  const taken = last?.type === 'task.merged';
  // A final is the newest take's, saved after it: none of an earlier take, and none where the take was undone — whose
  // save may land after the undo (the second review of PR #513: the board said final after ^Z).
  const own = mine.filter((e) => !(isSaved(e) && e.files.some((f) => f.as === 'final') && (!taken || e.seq < last.seq)));
  const folder = own.findLast((e): e is Saved => isSaved(e) && e.folder !== '')?.folder ?? '';
  return { taskId, files: versionOf(own).map((file) => fileOf(file, own, mine)), taken, folder };
};
/** The same, off the events a client holds (`madeHeld`). */
export const madeIn = (held: MadeHeld | undefined, taskId: string): Made => madeBy(held?.[taskId] ?? [], taskId);
/** **What a verdict's passing checks kept**, the task's own among them, as files of the record: a room's race reads its
 *  rooms' own verdicts. */
export const madeFrom = (v: { readonly checks: Rows; readonly own?: Rows | undefined }): readonly MadeFile[] => keptOnce(v).map((file) => fileOf(file, []));
/** The files there is a picture of — a film's frames, a PDF's pages — the ones a person looks at. */
export const madeLooks = (files: readonly MadeFile[]): readonly MadeFile[] => files.filter((f) => f.sheet !== null);
/** The record's files as Briefy kept them (`harness/kept.ts`): what a save copies. */
export const keptOf = (made: Made): readonly KeptFile[] =>
  made.files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes, ...(f.facts === undefined ? {} : { facts: f.facts }), ...(f.copy === null ? {} : { at: f.copy }), ...(f.sheet === null ? {} : { sheet: f.sheet }) }));
/** Whether an event is a save's record: the one test of a `task.saved` outside this module's readers. */
export const isSaved = (e: Stamped): e is Saved => e.type === 'task.saved';
/** Whether an event says a file was made: a save's record, or a verdict whose passing checks kept one. */
export const namesMade = (e: Stamped): boolean => isSaved(e) || (e.type === 'task.verified' && keptBy(e).length > 0);
/** **Every fingerprint a task's own record names**, not only the version it speaks of: each verdict's kept files, passing
 *  or not, the task's own checks' too, and each save's, drafts and finals alike — what Briefy's store keeps for the task
 *  (`harness/kept-retention.ts`). */
export const madePrints = (events: readonly Stamped[], taskId: string): ReadonlySet<string> =>
  new Set(ownOf(events, new Set([taskId])).flatMap((e) => (e.type === 'task.verified' ? [...e.checks, ...(e.own ?? [])].flatMap((c) => c.kept ?? []) : isSaved(e) ? e.files : [])).map((f) => f.sha256));
/** **What Briefy's copy still stands for**: the fingerprints of a task's files its record shows no copy of in the person's
 *  folder — no draft and no final saved or there already — so Briefy's is the only one: a draft the disk refused, a task
 *  finished before drafts were saved. Whether the task waits for its take or was taken is its row's to say, not its
 *  record's: a goal's landing takes its tasks with no take of their own (`harness/kept-retention.ts` keeps these while
 *  the task is done or merged). */
export const madeOwed = (made: Made): readonly string[] => made.files.filter((f) => f.drafts.length === 0 && f.final === null).map((f) => f.sha256);

/** What a client holds of each task's record: the events it read off, as they arrive live and on attach — so the board
 *  and the take's offer read the record the daemon reads (`ui/screens/live-worker.ts`). A verdict that kept nothing is
 *  no part of any record, and is not held. */
export type MadeHeld = Readonly<Record<string, readonly Stamped[]>>;
const HELD = 24;
export const madeHeld = (held: MadeHeld | undefined, e: Stamped): MadeHeld | undefined => {
  const id = 'taskId' in e ? e.taskId : undefined;
  if (id === undefined || !MADE_TYPES.includes(e.type) || (e.type === 'task.verified' && keptBy(e).length === 0)) return held;
  const was = held?.[id] ?? [];
  return was.some((one) => one.seq === e.seq) ? held : { ...held, [id]: [...was, e].slice(-HELD) };
};

/** **The version that landed** (the review of PR #513): of the drafts of a task and of the fixes filed against it, the
 *  newest whose completion checked `tip` — the very commit taken. Undefined where none did. */
export const landedDraft = (events: readonly Stamped[], tip: string): Saved | undefined =>
  tip === '' ? undefined : events.toSorted((a, b) => a.seq - b.seq).findLast((e): e is Saved => e.type === 'task.saved' && e.head === tip && e.files.some((f) => f.as === 'draft'));
/** **The fix's save a carry writes on its task** (`harness/kept-saved.ts carriedDraft`): its draft of the very commit
 *  carried, `checked`; else its newest draft, which no completion of that commit made. Undefined where it saved none. */
export const carriedSave = (saves: readonly Stamped[], head: string): { readonly save: Saved; readonly checked: boolean } | undefined => {
  const landed = landedDraft(saves, head);
  if (landed !== undefined) return { save: landed, checked: true };
  const newest = saves.toSorted((a, b) => a.seq - b.seq).findLast((e): e is Saved => isSaved(e) && e.files.some((f) => f.as === 'draft'));
  return newest === undefined ? undefined : { save: newest, checked: false };
};
/** **The version a completion checked**, for a task finished before drafts were saved (`harness/kept-saved.ts`): of these
 *  tasks' events, the newest `task.done` whose completion checked `tip`, the files that completion's own verdict kept —
 *  its task's newest before it — and whether every check of it passed (the second review of PR #513: the newest passing
 *  verdict was kept, of another commit or of a fix that never landed). `none` where no completion checked `tip`;
 *  `untraced` where no completion of these tasks says which commit it checked — all finished before that was written. */
export const checkedAt = (events: readonly Stamped[], tip: string): { readonly files: readonly KeptFile[]; readonly passed: boolean } | 'none' | 'untraced' => {
  const sorted = events.toSorted((a, b) => a.seq - b.seq);
  const done = tip === '' ? undefined : sorted.findLast((e) => e.type === 'task.done' && e.completion?.head === tip);
  if (done?.type !== 'task.done') return sorted.some((e) => e.type === 'task.done' && e.completion !== undefined) ? 'none' : 'untraced';
  const verdict = sorted.findLast((e): e is Verified => e.type === 'task.verified' && e.taskId === done.taskId && e.seq < done.seq);
  if (verdict === undefined) return { files: [], passed: false };
  return { files: keptOnce(verdict), passed: verdict.passed && verdict.ungated !== true && verdict.checks.every((c) => c.ok) };
};
/** Whether any of these drafts is of a file a check kept: else a take has nothing to keep as final, and says nothing. */
export const keptAny = (events: readonly Stamped[]): boolean => events.some((e) => e.type === 'task.saved' && e.files.some((f) => f.as === 'draft'));

/** A film's `18.0 s`, `1080×1920`, `sound`; a workbook's sheets, formulas and errors; a deck's slides; a PDF's pages. */
const partsOf = (facts: Facts): readonly string[] => {
  if ('sheets' in facts) return [plural(facts.sheets, 'sheet'), plural(facts.formulas, 'formula'), facts.errors === 0 ? 'no errors' : plural(facts.errors, 'error'), ...(facts.unworked === 0 ? [] : [`${String(facts.unworked)} not worked out`])];
  if ('slides' in facts) return [plural(facts.slides, 'slide')];
  if ('pages' in facts) return [plural(facts.pages, 'page')];
  return [...(facts.seconds === null ? [] : [secondsSaid(facts.seconds)]), `${String(facts.width)}×${String(facts.height)}`, soundSaid(facts)];
};
/** What Briefy measured, as a check's line says it: `3.0 s 1920×1080 no sound`, `2 sheets 14 formulas no errors`. */
const factsSaid = (facts: Facts): string => partsOf(facts).join(' ');
/** What a file's sheet is of: a PDF's pages, a film's frames. */
const sheetOfWhat = (file: Pick<KeptFile, 'facts'>): string => (file.facts !== undefined && 'pages' in file.facts ? 'pages' : 'frames');
/** The first letters of a fingerprint: enough to tell two builds of one name apart at a glance. */
const SHA_CHARS = 8;
const keptSaid = (file: KeptFile): string => `${file.path} ${fileSize(file.bytes)} ${file.sha256.slice(0, SHA_CHARS)}${file.facts === undefined ? '' : ` ${factsSaid(file.facts)}`}`;
/** What a green check kept, on the check's own line: `kept out/final.mp4 44 KB 1a2b3c4d 6.0 s 1080×1920 no sound`; ''
 *  for a check that keeps none, or did not pass. */
export const keptOnCheck = (check: { readonly ok: boolean; readonly kept?: readonly KeptFile[] | undefined }): string =>
  check.ok && check.kept !== undefined && check.kept.length > 0 ? `kept ${check.kept.map(keptSaid).join(', ')}` : '';

/** Briefy's home folder of kept files, as every surface names it: `~/.briefy/artifacts` on the daemon's machine. */
const STORE = 'artifacts';
const measuresOf = (f: MadeFile): string => (f.facts === undefined ? fileSize(f.bytes) : [...partsOf(f.facts), fileSize(f.bytes)].join(' · '));
/** What every reading of the record says once Briefy's store let a file's copy go (`unkept`): never a place in the store. */
const GONE = 'Briefy’s copy is gone from its store';
/** That Briefy still has the file a save did not write — said only while the record knows its copy is there. */
const keepsIt = (f: MadeFile): string => (f.unkept || f.unsaved?.gone === true ? '' : ' — Briefy still keeps it');
/** Where the person has the file now. */
const whereOf = (f: MadeFile, { taken }: Pick<Made, 'taken'>): string => {
  if (f.final !== null) return `kept as final in your folder: ${f.final}`;
  const draft = f.drafts.at(-1);
  const final = taken && f.unsaved !== null ? `; not kept as final: ${f.unsaved.why}` : '';
  if (draft !== undefined) return `a draft in your folder: ${draft}${final}`;
  if (f.unsaved !== null) return `not saved to your folder: ${f.unsaved.why}${keepsIt(f)}`;
  return f.unkept ? 'not in your folder' : 'only in Briefy’s store';
};
/** Where Briefy's own copy is, as the one line says it: its place in the store, or that it is gone. */
const copySaid = (f: MadeFile): string => (f.unkept ? ` · ${GONE}` : f.copy === null ? '' : ` · Briefy’s copy: ${STORE}/${f.copy}`);

/** **One line for all of it** — the chat's board and anywhere a task is one line: each file, what it is, its measures,
 *  where the person has it and where Briefy's copy is, or that it is gone. '' where it made nothing. */
export const madeLine = (made: Made): string =>
  made.files.map((f) => `${KIND[f.kind]} ${f.path} (${measuresOf(f)}) · ${whereOf(f, made)}${copySaid(f)}`).join('; ');

/** **The short form, for a narrow row**: where the person's copy is, in three words. '' where it made nothing known. */
export const madeShort = (made: Made): string => {
  if (made.files.some((f) => f.final !== null)) return 'final in your folder';
  if (made.files.some((f) => f.drafts.length > 0)) return 'draft in your folder';
  return made.files.some((f) => f.unsaved !== null) ? 'not in your folder' : '';
};

/** **A report's lines**, the screen's and the chat's alike: each file with its measures, Briefy's copy — or that it is
 *  gone — and the sheet of its frames, then the person's draft and final — or why not. */
export const madeLines = (made: Made): readonly string[] => made.files.flatMap((f) => [
  `${f.path} — ${KIND[f.kind]}, ${measuresOf(f)}`,
  ...(f.unkept ? [GONE] : f.copy === null ? [] : [`Briefy’s copy → ${STORE}/${f.copy}`]),
  ...(f.sheet === null ? [] : [`its ${sheetOfWhat(f)} → ${STORE}/${f.sheet}`]),
  ...f.drafts.slice(-1).map((draft) => `draft in your folder → ${draft}`),
  ...(f.final === null ? [] : [`final in your folder → ${f.final}`]),
  ...(f.unsaved === null ? [] : [`${made.taken ? 'not kept as final' : 'not saved to your folder'} — ${f.unsaved.why}${keepsIt(f)}`]),
  ...(made.taken && f.final === null && f.unsaved === null ? ['not kept as final — no save of it was recorded'] : []),
]);

/** Why a file no save of which is recorded is not in the person's folder (a task finished before drafts were saved). */
const NO_SAVE = 'no save of it is recorded';
/** Where a version's file is, for a sentence about the work: `saved as a draft: Exports/Drafts/…`, or why it is not in the
 *  person's folder — and, where Briefy's store let its copy go, that it is gone. **Never a take asked of a file that is not
 *  there without its why** (the plan of 2026-11-30: "Keep it as final?" was asked of a film no save could write, and the
 *  person was not told where it was): a file no save is recorded of says so too, and that Briefy still keeps it. */
const readySaid = (f: MadeFile): string => {
  const draft = f.drafts.at(-1);
  if (draft !== undefined) return `saved as a draft: ${draft}`;
  if (f.unsaved !== null) return `not in your folder: ${f.unsaved.why}${f.unkept ? `, and ${GONE}` : ''}`;
  return `not in your folder: ${NO_SAVE}${f.unkept ? `, and ${GONE}` : keepsIt(f)}`;
};

/** **The file a sentence about the work leads with**: one a check the task's own `.briefy.json` added kept (`added`, by
 *  its bytes), else the first this task saved new (`fresh`), else its first. A second film's task made the first Reel
 *  again beside its new 30-second Short, and the offer led with the old Reel's 15 seconds and its old draft (2026-11-29)
 *  — and still did where the Reel came out in other bytes, or its old draft had been tidied away, as both then counted as
 *  new. */
const leadOf = (made: Made): MadeFile | undefined => made.files.find((f) => f.added) ?? made.files.find((f) => f.fresh) ?? made.files[0];

/** **Whether the work made nothing new**: every file of its version has the very bytes of one already in the person's
 *  folder (`again`). The task for a 30-second Short kept only the first Reel's bytes again, and was offered as "Your film
 *  is ready — 15.0 s" (2026-11-29): Briefy held the fact and said the opposite. */
export const madeAgain = (made: Made): boolean => made.files.length > 0 && made.files.every((f) => f.again);
/** That nothing new was made, and the earlier file: after "No" or "no", as the sentence has it. */
const againSaid = (f: MadeFile): string => `new ${KIND[f.kind]} was made: its checks kept the one already in your folder, ${f.drafts.at(-1) ?? ''}`;

/** **The take, as the person is asked it** (the owner, 2026-11-29): what is ready, Briefy's own measures, and where its
 *  draft is — `Your film is ready — 18.0 s · 1080×1920 · sound — saved as a draft: Exports/Drafts/…. Keep it as final?`.
 *  It leads with the file the task made new (`leadOf`) and counts the rest. Where it made nothing new (`madeAgain`), it
 *  says so and names the earlier file, never that anything is ready. Null where the task made no file, or is taken already. */
export const madeAsk = (made: Made): string | null => {
  const first = leadOf(made);
  if (first === undefined || made.taken) return null;
  const more = made.files.length > 1 ? ` (and ${plural(made.files.length - 1, 'more file')})` : '';
  const measures = first.facts === undefined ? fileSize(first.bytes) : partsOf(first.facts).join(' · ');
  if (madeAgain(made)) return `No ${againSaid(first)} — ${measures}${more}. Keep the work anyway?`;
  return `Your ${KIND[first.kind]} is ready — ${measures} — ${readySaid(first)}${more}. Keep it as final?`;
};

/** **Where the work's file is, for a sentence about the work** (`harness/no-checks.ts`): `saved as a draft: Exports/Drafts/…`,
 *  or why it is not in the person's folder, of the file the offer leads with (`leadOf`) — or, where the work made nothing
 *  new, that no new one was made and the earlier file; '' where it made no file. */
export const madeReady = (made: Made): string => {
  const first = leadOf(made);
  if (first === undefined) return '';
  return madeAgain(made) ? `no ${againSaid(first)}` : readySaid(first);
};

/** A file as its reviewer is told it: its path, Briefy's measures, its whole fingerprint — so a reviewer that opens a file
 *  of that name knows whether it is these bytes — and its picture. */
const reviewSaid = (f: MadeFile, dir: string): string =>
  `${f.path} (${fileSize(f.bytes)}${f.facts === undefined ? '' : `, ${factsSaid(f.facts)}`}, sha256 ${f.sha256})${f.sheet === null ? '' : `, its ${sheetOfWhat(f)} drawn on one picture at ${dir}/${f.sheet}`}`;
/** The reviewer's word that nothing new was made (`madeAgain`): each file, and the earlier one of the person's it is. */
const againForReview = (made: Made): string => {
  const first = leadOf(made);
  return first === undefined || !madeAgain(made) ? '' : ` No new ${KIND[first.kind]} was made: what its checks kept has the very bytes of what is already in the person's folder (${made.files.map((f) => `${f.path} is ${f.drafts.at(-1) ?? ''}`).join('; ')}).`;
};
/** **What a reviewer does first with what a task made** (the walk of 2026-11-29: a new user asked for a 30-second Short,
 *  and its review passed the 15-second Reel it kept, the two side by side in its brief): it holds the file against what
 *  the owner asked, before it reads a line of the diff. */
const COMPARE = ' First, before the diff, compare this file — its measures and what it shows — with what the owner asked, in the request and their own words in this brief: each way it is not what they asked is a finding on the file and line that make it.';
/** **What a reviewer's brief says of what the change made** (`harness/kept-shown.ts`), '' where it made nothing: each file
 *  with Briefy's measures and fingerprint, and its picture by its path on the daemon's machine, which is where the
 *  reviewer reads it — and, where nothing new was made, that plainly; then that it compares them with the owner's words
 *  first. A reviewer that cannot read files is told not to guess: the same line goes to a call with no tools
 *  (`review-call.ts`). */
export const madeForReview = (made: Made, dir: string): string => {
  if (made.files.length === 0) return '';
  const look = madeLooks(made.files).length > 0
    ? ' Read each picture and judge what it shows against the request: the diff does not show how the result looks. Each picture lies outside your checkout, in a folder your sandbox lets you read: read it there. A fault you see in it is a finding on the file and line that make it. If you cannot read files, say nothing of how the result looks.'
    : '';
  return `Briefy built the result of this change itself, measured it and kept it: ${made.files.map((f) => reviewSaid(f, dir)).join('; ')}.${againForReview(made)}${COMPARE}${look}`;
};
/** **Why a task that made a file gets a reviewer's session**, as its row says it (`harness/review-size.ts depthOf`): what
 *  it made, and what its reviewer does with it — opens the picture Briefy drew of it (a film's frames, a PDF's pages),
 *  or, for a file Briefy draws none of (a workbook, a .pptx deck), checks what Briefy measured of it. Never a promise to
 *  open what its sandbox cannot. '' where it made nothing. */
export const madeDepthSaid = (made: Made): string => {
  const [first, ...more] = made.files;
  if (first === undefined) return '';
  const one = more.length === 0;
  const does = madeLooks(made.files).length === 0 ? `checks what Briefy measured of ${one ? 'it' : 'them'}` : one ? 'opens its picture and checks it' : 'opens the pictures Briefy drew and checks them';
  return `review: full · it made ${one ? `a ${KIND[first.kind]}` : plural(made.files.length, 'file')} — a reviewer ${does} against what was asked`;
};
/** **One result of a race, as the card you pick from says it** (`harness/kept-shown.ts pickCard`): each look with its
 *  measures and where its sheet is under Briefy's home. */
export const looksSaid = (files: readonly MadeFile[]): string =>
  files.map((f) => `${f.path}${f.facts === undefined ? '' : ` ${factsSaid(f.facts)}`} · its ${sheetOfWhat(f)} → ${STORE}/${f.sheet ?? ''}`).join('; ');

/** **The news of one save**, as the conversation's row says it: what went where, or why nothing did and for how long
 *  Briefy's store keeps it — each file's, where one save had several — with the row's key and its task (`ui/forms.ts`).
 *  A row stays in the conversation after its moment, and is read off its one save, so it says the store's rule and
 *  never that the copy is there still: the record says when it is gone (`madeLines`). */
export const madeNews = (e: News & { readonly seq?: number }): { readonly key: string; readonly taskId: string; readonly ok: boolean; readonly subject: string; readonly result: string } => {
  const head = { key: `saved:${String(e.seq ?? 0)}`, taskId: e.taskId };
  const why = (f: News['files'][number]): string => `${f.why}${f.gone === true ? '' : ` — Briefy’s store keeps it at least ${String(KEPT_DAYS)} days after the task ends`}`;
  const [only] = e.files;
  if (e.files.some((f) => f.saved === null)) {
    const each = e.files.length === 1 && only !== undefined ? why(only) : e.files.map((f) => `${f.path}: ${f.saved ?? `not saved — ${why(f)}`}`).join('; ');
    return { ...head, ok: false, subject: e.files.some((f) => f.saved !== null) ? '✗ not all saved to your folder' : '✗ not saved to your folder', result: `${each} · /report ${e.taskId}` };
  }
  const fresh = e.files.filter((f) => f.already !== true).flatMap((f) => (f.saved === null ? [] : [f.saved]));
  if (fresh.length === 0) return { ...head, ok: true, subject: 'already in your folder', result: e.files.flatMap((f) => (f.saved === null ? [] : [f.saved])).join(', ') };
  const final = e.files.some((f) => f.as === 'final');
  return { ...head, ok: true, subject: `✓ ${final ? 'kept as final' : 'saved a draft'} in your ${e.folder === '' ? 'project' : e.folder} folder`, result: fresh.join(', ') };
};
/** The same news as the merge line's last part: `kept as final in your Coffee Cart folder: Exports/Final/…` — and,
 *  `noDraft`, where it came from Briefy's own copy because no draft was saved first (a task finished before drafts). */
export const madeTail = (e: News, o: { readonly noDraft?: boolean } = {}): string => {
  const said = madeNews(e);
  return `${said.subject.replace(/^[✓✗] /u, '')}: ${said.result}${o.noDraft === true && said.ok ? ' — from Briefy’s own copy, as no draft was saved first' : ''}`;
};
