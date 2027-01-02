// The turn ledger (rooms P2, task row 6; the reference's "Turn ledger"): every prompt you send a room, and every end of
// a turn, the room's whole checkout is kept as a commit under a hidden ref — tracked files and new ones, never what the
// repo ignores — so a turn can be undone, read as its own diff, or tried again in another CLI. It covers what the
// vendors' own undo misses: one CLI removed its undo (the request to bring it back has 513 reactions), and the other's
// rewind does not see an edit a shell command made (the reference's "Turn ledger"). Each snapshot is built in an index of its own, so your staging,
// your HEAD and your branch are never touched; the hook that says a prompt was sent waits for its snapshot, so the
// turn's first edit always lands after it.
//
//   refs/briefy/room/<branch>/<n>/before   the checkout when you sent turn n; its parent is HEAD then
//   refs/briefy/room/<branch>/<n>/after    the checkout when turn n ended; its parent is `before`, so
//                                          `git show …/<n>/after` is the turn's own diff
//   refs/briefy/room/<branch>/<n>/undone   what was there when `/undo` took turn n back
//
// Keyed by the room's branch, which git keeps unique in a repo: two Briefy homes on one repo never share a ledger. A
// jailed worker writes none of these refs (`gitWritableOf` opens no `refs/briefy`): only the daemon keeps them.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, rename as move, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { Worktree } from '../workers/worktree.js';
import { git } from './results.js';
import { indexOf, inCheckout as inRoom, treeNow } from './work-now.js';
import { ownTemp } from '../workers/own-temp.js';

/** One turn: what you asked, when, and the checkout before it, after it — and when that was — what its CLI said at its
 *  end ('' where it said nothing a hook carries), and when `/undo` took it back. */
export type Turn = { readonly n: number; readonly asked: string; readonly at: number; readonly before: string; readonly after: string | null; readonly endedAt: number | null; readonly said: string; readonly undone: string | null };

/** The room a ledger is kept for: its checkout, its branch, and the repo whose refs hold it. */
export type Room = Pick<Worktree, 'path' | 'branch' | 'repo'>;

export type TurnLedger = {
  /** A prompt was sent: the checkout as it stands, before the turn touches it. A turn whose end no signal said (an
   *  interrupt the hooks miss) is ended first, as it stands now. */
  readonly asked: (prompt: string) => Promise<void>;
  /** The turn ended: the checkout as the turn left it, kept with what its CLI said at its end (`said`, read as the
   *  snapshot is written: the CLI's last word lands just after its turn's end — task row 113), and that turn told back.
   *  With no turn open the room is at rest, and its own index catches up with the checkout — the next prompt then waits
   *  only on what changes before it. */
  readonly ended: (said?: () => string) => Promise<Turn | null>;
  /** Its CLI's last word, heard after its turn's end was kept: the end shows in its reading, or on its title, before
   *  the hook that carries the word is heard, so without this no turn would keep one, and an agent's answer would show
   *  nothing on a phone. The end is kept again with the word. A turn still open keeps it at its end, and one
   *  that has its word is left as it is. */
  readonly said: (text: string) => Promise<void>;
  /** Every turn, oldest first. */
  readonly turns: () => Promise<readonly Turn[]>;
  /** The checkout back to how it was before turn `n` — or before the newest turn not yet undone that changed a file.
   *  What was there is kept first. Says how many files it took back. */
  readonly undo: (n: number | null) => Promise<Result<string, string>>;
  /** The room's branch named after its work (task row 92). `rename` is handed the lines that move every turn onto a
   *  name, for the one `update-ref --stdin` that moves the branch too — so the two never part, and no sweep in between
   *  reads the turns as a gone branch's — and answers the name taken, or null where none was. Queued, so no turn is
   *  kept under the old name meanwhile; read and kept under the new one from then on. */
  readonly renamed: (rename: (moves: (to: string) => string) => Promise<string | null>) => Promise<string | null>;
};

/** A prompt the CLI wrote to itself rather than one you sent: the note a background task of its own leaves when it
 *  ends comes in as a prompt, and its hook fires for it as for yours (measured on 2.1.283, 2026-09-27). */
const CLI_NOTE = '<task-notification>';
export const fromTheCli = (prompt: string): boolean => prompt.trimStart().startsWith(CLI_NOTE);

const NS = 'refs/briefy/room';
type Kind = 'before' | 'after' | 'undone';
export const turnRef = (branch: string, n: number, kind: Kind): string => `${NS}/${branch}/${String(n)}/${kind}`;

const TITLE_CHARS = 60;
const KEY_CHARS = 16;
/** Where a room's own index lives: under Briefy's home, which the jail hides from the worker, named for the room. */
const keptIndexOf = (room: Pick<Room, 'repo' | 'branch'>): string => join(paths.home, 'turns', `${createHash('sha256').update(`${room.repo}\u0000${room.branch}`).digest('hex').slice(0, KEY_CHARS)}.index`);

/** The index a room's snapshots are built in: Briefy's own, never the checkout's — that one is yours — and kept from one
 *  snapshot to the next, so each reads again only the files that changed since the last. Seeded once from the
 *  checkout's: an index written the second its files were marks them all for a re-read (git's racy-clean rule) — 150 ms
 *  at every prompt on a fresh checkout of 2,000 files, where the kept one pays it once. */
const keptIndex = async (room: Room): Promise<string> => {
  const file = keptIndexOf(room);
  if (existsSync(file)) return file;
  await mkdir(dirname(file), { recursive: true });
  const real = await indexOf(room.path);
  if (real !== null) await tryCatch(() => copyFile(real, file));
  return file;
};

/** A throwaway index for the length of `work` — for a tree that is not the checkout's (`againBase`). */
const withIndex = async <T>(work: (index: string) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const dir = await ownTemp('index');
  try {
    return await work(join(dir, 'index'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** The checkout's files as one tree — everything `git add -A` would take — written with `index`. The one part a
 *  prompt waits on: once the tree is written, the turn may touch any file (two git calls, ~35 ms). */
const treeIn = async (at: string, index: string): Promise<Result<string, string>> => {
  const added = await inRoom(at, ['add', '-A'], index);
  return added.ok ? inRoom(at, ['write-tree'], index) : added;
};

/** A tree kept as a commit on `parent` — a sha, or `HEAD` as it is now. */
const commitOf = (at: string, tree: string, parent: string, text: string): Promise<Result<string, string>> => inRoom(at, ['commit-tree', tree, '-p', parent, '-F', '-'], undefined, text);

/** The whole checkout as one commit on `parent`. */
const snapshot = async (room: Room, parent: string, text: string): Promise<Result<string, string>> => {
  const tree = await treeIn(room.path, await keptIndex(room));
  return tree.ok ? commitOf(room.path, tree.value, parent, text) : tree;
};

/** A turn's commit message: the ledger's own line, then — for the checkout before it — every word you sent, and for
 *  the checkout after it, what its CLI said at the turn's end. */
const message = (n: number, kind: Kind, prompt = ''): string => {
  const first = prompt.split('\n')[0]?.trim() ?? '';
  const title = first.length > TITLE_CHARS ? `${first.slice(0, TITLE_CHARS)}…` : first;
  return prompt === '' ? `turn ${String(n)} ${kind}\n` : `turn ${String(n)} ${kind} · ${title}\n\n${prompt}\n`;
};

type Held = { n: number; asked: string; at: number; before: string; after: string | null; endedAt: number | null; said: string; undone: string | null };

const RECORD = '\u001e';
/** A ref's last two parts are its turn and its kind; what is before them is the room's branch. */
const TURN_PARTS = 2;
const FIELD = '\u0000';
const MS = 1000;

/** One ref of a room's ledger as `for-each-ref` says it: its turn, its kind, and what it holds — null for anything
 *  else under the prefix. */
const refIn = (prefix: string, record: string): { readonly n: number; readonly kind: string; readonly sha: string; readonly at: number; readonly body: string } | null => {
  const [name = '', sha = '', unix = '0', body = ''] = record.replace(/^\n/u, '').split(FIELD);
  const [nText = '', kind = ''] = name.slice(prefix.length).split('/');
  const n = Number(nText);
  return name.startsWith(prefix) && Number.isInteger(n) && n > 0 ? { n, kind, sha, at: Number(unix) * MS, body } : null;
};

/** A turn read back, or none where it has no `before`: nothing could be undone to. */
const turnFrom = (n: number, t: Partial<Held>): Turn[] => (t.before === undefined ? [] : [{ n, asked: t.asked ?? '', at: t.at ?? 0, before: t.before, after: t.after ?? null, endedAt: t.endedAt ?? null, said: t.said ?? '', undone: t.undone ?? null }]);

/** The turns a room's refs hold, oldest first, or null where git could not list them: never read as none. */
export const readTurns = async (room: Pick<Room, 'branch' | 'repo'>): Promise<readonly Turn[] | null> => {
  const prefix = `${NS}/${room.branch}/`;
  // git's own escapes: a NUL cannot ride in an argument, only come back in the output.
  const listed = await git(room.repo, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(creatordate:unix)%00%(contents:body)%1e', prefix]);
  if (!listed.ok) return null;
  const turns = new Map<number, Partial<Held>>();
  for (const r of listed.value.split(RECORD).map((record) => refIn(prefix, record))) {
    if (r === null) continue;
    const t = turns.get(r.n) ?? {};
    if (r.kind === 'before') Object.assign(t, { before: r.sha, at: r.at, asked: r.body.trim() });
    else if (r.kind === 'after') Object.assign(t, { after: r.sha, endedAt: r.at, said: r.body.trim() });
    else if (r.kind === 'undone') t.undone = r.sha;
    turns.set(r.n, t);
  }
  return [...turns.entries()].flatMap(([n, t]) => turnFrom(n, t)).sort((a, b) => a.n - b.n);
};

/** Whether a turn changed a file: its checkout after it differs from before it. One that never ended counts. */
export const turnChanged = async (room: Room, t: Turn): Promise<boolean> => {
  if (t.after === null) return true;
  const trees = await git(room.repo, ['rev-parse', `${t.before}^{tree}`, `${t.after}^{tree}`]);
  const [before, after] = trees.ok ? trees.value.trim().split('\n') : [];
  return before !== after;
};

/** The turn `/undo` takes back where none is named: the newest not yet undone that changed a file. */
const newestUndoable = async (room: Room, turns: readonly Turn[]): Promise<Turn | undefined> => {
  for (const t of [...turns].reverse()) if (t.undone === null && (await turnChanged(room, t))) return t;
  return undefined;
};

/** The checkout moved from `now` to `to` — only the paths that differ between the two are written or removed, so
 *  Briefy's own files in it and a linked `node_modules` are never touched — and your staging then put back on HEAD:
 *  what moved, in words, with the staging said where it could not be. */
const restore = async (room: Room, index: string, now: string, to: string): Promise<Result<string, string>> => {
  const files = await git(room.repo, ['diff', '--name-only', '-z', now, to]);
  const moved = await inRoom(room.path, ['read-tree', '-m', '-u', now, to], index);
  if (!moved.ok) return moved;
  const unstaged = await inRoom(room.path, ['reset', '-q']);
  return ok(`${filesBack(files.ok ? files.value.split(FIELD).filter((f) => f !== '').length : 0)}${unstaged.ok ? '' : ` · your staging could not be put back on HEAD (${unstaged.error}), so what was staged before the undo still is — \`git reset -q\` in ${room.path} puts it back`}`);
};

/** How many files an undo took back, in words. */
const filesBack = (files: number): string => (files === 0 ? 'nothing differed' : files === 1 ? '1 file back as it was' : `${String(files)} files back as they were`);

const KINDS: readonly Kind[] = ['before', 'after', 'undone'];
/** The `update-ref --stdin` lines that move these turns' refs from one branch's name to another's. */
const movesOf = (turns: readonly Held[], from: string) => (to: string): string =>
  turns.flatMap((t) => KINDS.flatMap((kind) => { const sha = t[kind]; return sha === null ? [] : [`create ${turnRef(to, t.n, kind)} ${sha}\n`, `delete ${turnRef(from, t.n, kind)} ${sha}\n`]; })).join('');

export const turnLedger = (opened: Room): TurnLedger => {
  let room = opened;
  let queue: Promise<unknown> = Promise.resolve();
  /** One thing at a time: an end and the next prompt a moment later must not number or snapshot over each other. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  let known: Held[] | null = null;
  // A listing that failed is read again next time: taken as none, the next turn would be numbered over kept ones.
  const all = async (): Promise<Held[] | null> => (known ??= (await readTurns(room))?.map((t) => ({ ...t })) ?? null);
  const keep = async (n: number, kind: Kind, sha: string): Promise<boolean> => (await inRoom(room.path, ['update-ref', turnRef(room.branch, n, kind), sha])).ok;

  const close = async (t: Held, said = ''): Promise<Turn | null> => {
    const after = await snapshot(room, t.before, message(t.n, 'after', said));
    if (!after.ok || !(await keep(t.n, 'after', after.value))) return null;
    t.after = after.value;
    t.endedAt = Date.now();
    t.said = said;
    return { ...t };
  };

  /** Turn `n`'s `before`: the files' tree first — the prompt waits on that alone (`taken`) — then its commit and ref. */
  const begin = async (prompt: string, taken: () => void): Promise<void> => {
    const turns = await all();
    if (turns === null) return;
    const last = turns.at(-1);
    if (last?.after === null) await close(last);
    const n = (last?.n ?? 0) + 1;
    const tree = await treeIn(room.path, await keptIndex(room));
    taken();
    const before = tree.ok ? await commitOf(room.path, tree.value, 'HEAD', message(n, 'before', prompt)) : tree;
    if (before.ok && (await keep(n, 'before', before.value))) turns.push({ n, asked: prompt, at: Date.now(), before: before.value, after: null, endedAt: null, said: '', undone: null });
  };

  const undo = async (turns: Held[], n: number | null): Promise<Result<string, string>> => {
    const target = n === null ? await newestUndoable(room, turns) : turns.find((t) => t.n === n);
    return target === undefined ? err(n === null ? 'no turn of its own has changed a file yet — nothing to undo' : `it has no turn ${String(n)} — /turns lists them`) : undoTo(turns, target);
  };

  /** The checkout back to before `target`, what was there kept, and every turn from it on marked undone. */
  const undoTo = async (turns: Held[], target: Turn): Promise<Result<string, string>> => {
    const index = await keptIndex(room);
    const tree = await treeIn(room.path, index);
    const now = tree.ok ? await commitOf(room.path, tree.value, 'HEAD', message(target.n, 'undone')) : tree;
    if (!now.ok) return err(`what is there now could not be kept, so nothing was undone: ${now.error}`);
    const moved = await restore(room, index, now.value, target.before);
    if (!moved.ok) return err(`the checkout could not be put back: ${moved.error}`);
    for (const t of turns) if (t.n >= target.n && t.undone === null && (await keep(t.n, 'undone', now.value))) t.undone = now.value;
    return ok(`back to before turn ${String(target.n)} · ${moved.value} · what was there is kept (${turnRef(room.branch, target.n, 'undone')}) · your CLI still remembers the turn`);
  };

  return {
    asked: (prompt) => {
      let taken = (): void => undefined;
      const written = new Promise<void>((resolve) => {
        taken = resolve;
      });
      void inTurn(async () => {
        try {
          await begin(prompt, taken);
        } finally {
          taken();
        }
      });
      return written;
    },
    ended: (said) =>
      inTurn(async () => {
        const last = (await all())?.at(-1);
        if (last?.after === null) return close(last, said?.() ?? '');
        await treeIn(room.path, await keptIndex(room));
        return null;
      }),
    said: (text) =>
      inTurn(async () => {
        const last = (await all())?.at(-1);
        if (text === '' || last === undefined || last.after === null || last.said !== '') return;
        const tree = await inRoom(room.path, ['rev-parse', `${last.after}^{tree}`]);
        const after = tree.ok ? await commitOf(room.path, tree.value.trim(), last.before, message(last.n, 'after', text)) : tree;
        if (after.ok && (await keep(last.n, 'after', after.value))) Object.assign(last, { after: after.value, said: text });
      }),
    turns: () => inTurn(async () => (await all() ?? []).map((t) => ({ ...t }))),
    undo: (n) => inTurn(async () => { const turns = await all(); return turns === null ? err('this room’s turns could not be read, so nothing was undone') : undo(turns, n); }),
    renamed: (rename) =>
      inTurn(async () => {
        const turns = await all(), to = turns === null ? null : await rename(movesOf(turns, room.branch));
        if (to === null) return null;
        await tryCatch(() => move(keptIndexOf(room), keptIndexOf({ ...room, branch: to })));
        room = { ...room, branch: to };
        return to;
      }),
  };
};

/** `tree` as a commit on the one `head` names — `head` is that commit and its tree, a line each — or that commit itself
 *  where the two trees are one. */
const keptOn = (at: string, tree: Result<string, string>, head: Result<string, string>, text: string): Promise<Result<string, string>> => {
  if (!tree.ok || !head.ok) return Promise.resolve(tree.ok ? head : tree);
  const [parent = '', parentTree = ''] = head.value.trim().split('\n');
  return tree.value.trim() === parentTree ? Promise.resolve(ok(parent)) : commitOf(at, tree.value.trim(), parent, text);
};

/** Where a turn tried again in another CLI starts (`/again`): the checkout before turn `t`, as a commit on the HEAD it
 *  had then — without what Briefy put in the checkout (`own`: its rules files, a linked `node_modules`), which no branch
 *  may carry. That HEAD itself where nothing else was there. */
export const againBase = (room: Room, t: Turn, own: readonly string[]): Promise<Result<string, string>> =>
  withIndex(async (index) => {
    const read = await inRoom(room.path, ['read-tree', t.before], index);
    const ready = read.ok ? await inRoom(room.path, ['reset', '-q', `${t.before}^`, '--', ...own], index) : read;
    if (!ready.ok) return ready;
    const [tree, head] = await Promise.all([inRoom(room.path, ['write-tree'], index), git(room.repo, ['rev-parse', `${t.before}^`, `${t.before}^^{tree}`])]);
    return keptOn(room.path, tree, head, `where turn ${String(t.n)} of ${room.branch} began\n\n${t.asked}\n`);
  });

/** Where a room handed to another CLI starts (row 50): its checkout **as it is now** — what its turns left, committed
 *  or not — as a commit on its HEAD, without what Briefy put there (`own`). HEAD itself where nothing else is there. */
export const nowBase = async (room: Room, own: readonly string[]): Promise<Result<string, string>> => {
  const [tree, head] = await Promise.all([treeNow(room.path, own), inRoom(room.path, ['rev-parse', 'HEAD', 'HEAD^{tree}'])]);
  return keptOn(room.path, tree, head, `where ${room.branch} was handed over\n`);
};

/** The ledgers of rooms whose branch is gone — merged and given back, dropped — deleted: their snapshots go with the
 *  work they were kept for. A branch that is there keeps its ledger, whichever Briefy home opened its room. */
export const sweepLedgers = async (repo: string): Promise<void> => {
  const listed = await git(repo, ['for-each-ref', '--format=%(refname)', `${NS}/`]);
  const names = listed.ok ? listed.value.split('\n').filter((l) => l !== '') : [];
  const byBranch = new Map<string, string[]>();
  for (const name of names) {
    const branch = name.slice(NS.length + 1).split('/').slice(0, -TURN_PARTS).join('/');
    byBranch.set(branch, [...(byBranch.get(branch) ?? []), name]);
  }
  const gone: string[] = [];
  for (const [branch, refs] of byBranch) {
    if ((await git(repo, ['show-ref', '--verify', '-q', `refs/heads/${branch}`])).ok) continue;
    gone.push(...refs);
    await rm(keptIndexOf({ repo, branch }), { force: true });
  }
  if (gone.length > 0) await daemonGit(repo, ['update-ref', '--stdin'], { input: gone.map((name) => `delete ${name}\n`).join('') });
};
