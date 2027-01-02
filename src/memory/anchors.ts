// A worker's fact about a file lives until that file changes, not for a flat 14 days. A fact is kept with the files its
// text names (read the curator's way) that its own task changed — a file a task committed is one git has. Once per
// brief one `git log` over every such fact since the oldest of them says which files changed after the fact was learnt:
// those facts lapse at once. One whose task has landed and whose files have not changed since loses its fixed expiry:
// it lives until they do. Never one git call per fact.
//
// Landed first, because until then the fact is about a change the base does not hold: far more tasks are done than
// merged, and a done task that is never merged keeps the 14 days it always had. "After" is the author's time, which a
// rebase or a cherry-pick keeps, and the one commit that never counts is the fact's own task landing: Briefy squashes a
// task by default (`merge-way.ts`), and that squash is the change the fact is about, made after it. A `--no-ff` merge
// is not listed for a path at all — git follows the side that brought the file — so the task's own commits are what
// show, and they are older than the fact.
import type { Report } from '../workers/report.js';
import type { Memory, Store } from './store.js';
import { namesOf } from '../core/changes.js';

const FILE = 'file:';
const SECOND = 1000;

/** The tags a fact is kept with: each file its task changed that its text names. A path outside the checkout — an
 *  absolute one, one that climbs out — is not one git can say anything about. */
export const anchorsOf = (named: ReadonlySet<string>, changes: Report['changes']): readonly string[] =>
  [...new Set(changes.map((c) => c.path.replace(/^\.\//u, '')).filter((p) => !p.startsWith('/') && !p.split('/').includes('..') && named.has(p.toLowerCase())))]
    .sort()
    .map((p) => `${FILE}${p}`);

/** The files a fact lives until a change of: none for every fact but a worker's that its task tied to them. */
export const filesOf = (m: Pick<Memory, 'tags'>): readonly string[] => m.tags.filter((t) => t.startsWith(FILE)).map((t) => t.slice(FILE.length));

/** The same tags without the files: a fact a task found wrong is not held up by them any longer (`use.ts`). */
export const unanchored = (m: Pick<Memory, 'tags'>): readonly string[] => m.tags.filter((t) => !t.startsWith(FILE));

/** `own`: the commit that landed the fact's task, '' for none recorded; `landed`: whether that task is merged. */
type Landing = { readonly own: string; readonly landed: boolean };
type Anchored = Landing & { readonly m: Memory; readonly files: readonly string[] };

/** Each task's landing, by the source its facts were kept under (`task:<id>`): one read of the board per brief. */
const landings = (store: Store): ReadonlyMap<string, Landing> => {
  const rows = store.tasks();
  return new Map((rows.ok ? rows.value : []).map((r) => [`task:${r.id}`, { own: r.landed ?? '', landed: r.state === 'merged' }]));
};

const live = (store: Store, kind: 'project' | 'decision', repo: string): readonly Memory[] => {
  const rows = store.byKind(kind, repo);
  return rows.ok ? rows.value : [];
};

/** This repo's live facts a worker's task tied to the files it changed. */
export const anchoredIn = (store: Store, repo: string): readonly Anchored[] => {
  const tied = [...live(store, 'project', repo), ...live(store, 'decision', repo)].filter((m) => m.provenance === 'worker' && filesOf(m).length > 0);
  const tasks = tied.length === 0 ? new Map<string, Landing>() : landings(store);
  return tied.map((m) => ({ m, files: filesOf(m), own: '', landed: false, ...tasks.get(m.source) }));
};

/** The one `git log` a brief asks: every commit since the oldest such fact that touched any of their files, each a
 *  \x01, its sha and its author's time, then the files it touched, each whole (`-z`) and matched literally. */
export const logArgs = (anchored: readonly Anchored[], base: string): readonly string[] => {
  const since = Math.floor(Math.min(...anchored.map((a) => a.m.at)) / SECOND);
  return ['log', '--no-renames', '-z', `--since=@${String(since)}`, '--format=%x01%H %at', '--name-only', base, '--', ...new Set(anchored.flatMap((a) => a.files.map((f) => `:(literal)${f}`)))];
};

type Commit = { readonly sha: string; readonly at: number; readonly files: ReadonlySet<string> };

/** A commit's line as `logArgs` asks it, after the newline that ends one with no names. A file named like one, \x01 then
 *  hex, a space and digits, would be read as a commit: then only a fact's lapse may be misread. */
const HEAD = /^\n?\x01([0-9a-f]+) (\d+)$/u;
/** Each field is whole: a commit's line, then its names, the first of them after the newline git ends that line with. */
const commitsIn = (log: string): readonly Commit[] => {
  const out: { readonly sha: string; readonly at: number; readonly files: Set<string> }[] = [];
  for (const field of namesOf(log)) {
    const head = HEAD.exec(field), last = out.at(-1);
    if (head !== null) out.push({ sha: head[1] ?? '', at: Number(head[2]) * SECOND, files: new Set() });
    else last?.files.add(last.files.size === 0 ? field.replace(/^\n/u, '') : field);
  }
  return out;
};

/** Lapse every fact a commit after it touched a file of — its own task's landing aside — and lift the fixed expiry
 *  of every other whose task has landed. A read skips a lapsed fact from this moment; the curator's sweep takes the
 *  row away. Says how many lapsed. */
export const settleAnchored = (store: Store, anchored: readonly Anchored[], log: string, now: number): number => {
  const commits = commitsIn(log);
  const changed = (a: Anchored): boolean => commits.some((c) => c.sha !== a.own && c.at > a.m.at && a.files.some((f) => c.files.has(f)));
  const gone = anchored.filter(changed);
  for (const a of gone) store.setExpiry(a.m.id, now);
  for (const a of anchored) if (a.landed && a.m.expiresAt !== null && !gone.includes(a)) store.setExpiry(a.m.id, null);
  return gone.length;
};
