// What this client says when a project leaves briefy from any terminal: the daemon's own sentence, and under it
// what `^Z` would take back — named for what was done, since the hint is read against the sentence above it.
import { describe, expect, it } from 'vitest';
import { repoEvents } from './repo-events.js';
import { createSession, type ClientProps } from './session.js';
import { TEST_CAPS } from '../evals/frame-fixture.js';
import type { Client } from '../ui/client.js';
import { ok } from '../core/result.js';
import type { Stamped } from '../core/events.js';

/** Every method this client was asked to call: a `turn.run` among them is a line sent again. */
const called: string[] = [];
const client: Client = { call: (method) => { called.push(method); return Promise.resolve(ok(true)); }, attach: () => undefined, onEvent: () => () => undefined, close: () => undefined };
const props: ClientProps = { client, caps: TEST_CAPS, repo: '/a', candidate: 'fake:a', adapters: [], pending: [], fronts: null, board: [], profile: 'auto-edits', tail: [] };

/** The sidebar listing the folder this client stands in: nothing follows anywhere. */
const here = (): Promise<readonly { readonly repo: string }[]> => Promise.resolve([{ repo: '/a' }]);

type Acts = Parameters<typeof repoEvents>[1];
const heard = (e: Stamped, more: Partial<Acts> = {}): { readonly text: string; readonly undo: string | undefined }[] => {
  const said: { text: string; undo: string | undefined }[] = [];
  const on = repoEvents(createSession(props, { cols: 100, rows: 30 }), { say: (text, undo) => { said.push({ text, undo }); }, switchRepo: () => Promise.resolve(), sentHere: () => false, afterTurn: () => undefined, reposChanged: () => undefined, rechat: () => undefined, listed: here, ...more });
  on(e);
  return said;
};

/** Typed in `/b`, heard by this client in `/a`: the event is all it hears of it. */
const left: Stamped = { type: 'repo.left', path: '/Users/dev/code/f_0', name: 'f_0', removed: false, worktrees: 0, bytes: 0, tasks: 1, seq: 1, at: 1, repo: '/b' };

describe('a project that left, heard by a client', () => {
  // Task row 104: the terminal the line was typed in has the command's own answer in the corner, the long form of the
  // same news — the short one beside it was a second card for one act.
  it('says nothing in the folder the line was typed in, where its own answer is', () => {
    expect(heard({ ...left, repo: '/a' })).toEqual([]);
  });

  it('says the daemon\'s sentence with the row\'s name under it for ^Z', () => {
    expect(heard(left)).toEqual([{ text: 'f_0 is out of the sidebar — everything about it is kept; /repo add puts it back', undo: 'leaving f_0' }]);
  });

  // A set-aside hidden from `/repo` (M7) was never in the sidebar and did not leave: the hint says what ^Z
  // undoes in the words the sentence above it used.
  it('names a hidden set-aside by its label, as hidden', () => {
    expect(heard({ ...left, path: '/Users/dev/code/f_0@3fa85f64', label: 'f_0 (until 14 Sep)' })).toEqual([{ text: 'f_0 (until 14 Sep) is hidden from /repo — nothing is deleted; ^Z lists it again', undo: 'hiding f_0 (until 14 Sep)' }]);
  });
});

// Task row 104: `^Z` after leaving put this folder's conversation back — its lines are read again and nothing else is
// touched; a folder this client does not stand in is not its room, the one it was started in included.
describe('a conversation put back', () => {
  const reread = (e: Stamped): number => {
    let times = 0;
    repoEvents(createSession(props, { cols: 100, rows: 30 }), { say: () => undefined, switchRepo: () => Promise.resolve(), sentHere: () => false, afterTurn: () => undefined, reposChanged: () => undefined, rechat: () => { times += 1; }, listed: here })(e);
    return times;
  };
  it('reads the lines of the room again where this client stands, and nowhere else', () => {
    expect(reread({ type: 'chat.restored', from: 12, seq: 3, at: 3, repo: '/a' })).toBe(1);
    expect(reread({ type: 'chat.restored', from: 12, seq: 3, at: 3, repo: '/b' })).toBe(0);
    expect(reread({ type: 'chat.restored', from: 12, seq: 3, at: 3, repo: process.cwd() })).toBe(0);
  });
});

describe('a folder that became a repo, heard by the client standing in it', () => {
  const at = process.cwd();
  const born = (how: 'card' | 'hand'): Stamped => ({ type: 'repo.initialised', folder: at, files: 2, ignored: true, how, seq: 1, at: 1, repo: '/a' });

  // Piece 10 of the cards step: the line that raised the card was filed in its own call, so no send is promised or made.
  it('counts the first commit when briefy made it on the card, and promises no send', () => {
    called.length = 0;
    expect({ said: heard(born('card')), runs: called.filter((m) => m === 'turn.run').length }).toEqual({ said: [{ text: `${at} is a git project now — Briefy made its first commit (2 files, and a .gitignore)`, undo: undefined }], runs: 0 });
  });

  // T32: `git init` by hand made no commit and holds no line of yours — the sentence says only what happened.
  it('says only that it attached again when the repo was made by hand', () => {
    expect(heard(born('hand'))).toEqual([{ text: `${at} is a git repo now — briefy attached to it again`, undo: undefined }]);
  });
});

// The owner, 2026-11-30: a project Briefy made for a line typed where no project lives, the line filed there by the daemon
// in the same call. Its birth moves nobody; the filing moves the client whose line it was, after its turn, sending nothing.
describe('a project made for a line, heard by the clients', () => {
  const folder = '/Users/someone/Movies/Briefy/Spring Sale';
  const made: Stamped = { type: 'repo.initialised', folder, files: 1, ignored: true, how: 'card', made: { place: 'Movies › Briefy › Spring Sale', line: 'make a reel @Footage/a.mov', asked: 'the line as typed, hashed' }, seq: 1, at: 1, repo: folder };
  const filed: Stamped = { type: 'repo.chosen', folder, place: 'Movies › Briefy › Spring Sale', asked: 'the line as typed, hashed', filed: true, seq: 2, at: 2, repo: '/a' };

  it('moves nobody on the birth', () => {
    expect(heard(made, { sentHere: () => true })).toEqual([]);
  });

  /** `filed` heard by a client that knows `asked` as its own line or not: what it said, and its moves during and after the turn. */
  const chosenBy = ({ mine }: { readonly mine: boolean }): { readonly said: readonly string[]; readonly during: number; readonly after: number; readonly runs: number } => {
    called.length = 0;
    const moved: string[] = [];
    const later: (() => void)[] = [];
    const said = heard(filed, { sentHere: (asked) => mine && asked === 'the line as typed, hashed', afterTurn: (then) => { later.push(then); }, switchRepo: (path) => { moved.push(path); return Promise.resolve(); } });
    const during = moved.length;
    for (const then of later) then();
    return { said: said.map((x) => x.text), during, after: moved.length, runs: called.filter((m) => m === 'turn.run').length };
  };

  it('takes the client whose line was filed there once its turn is over, and sends nothing again', () => {
    expect(chosenBy({ mine: true })).toEqual({ said: ['your work is filed in Movies › Briefy › Spring Sale — this window goes there when Briefy has answered'], during: 0, after: 1, runs: 0 });
  });

  it('leaves every other client where it is, saying nothing', () => {
    expect(chosenBy({ mine: false })).toEqual({ said: [], during: 0, after: 0, runs: 0 });
    expect(heard({ ...filed, filed: undefined }, { sentHere: () => true })).toEqual([]);
  });

  // The walk, 2026-11-30: the turn ran in the folder the line was typed in, and the project's screen had no reply.
  it('takes the turn that filed the line along to the project, once, without the client\'s own note', async () => {
    const s = createSession(props, { cols: 100, rows: 30 });
    const before = s.state().screen;
    s.set({ screen: { ...before, lines: [{ kind: 'note', text: 'older', seq: 1 }, { kind: 'you', text: 'make a reel', at: 2, seq: 2 }, { kind: 'note', text: 'your work is filed', seq: 3 }, { kind: 'reply', turnId: 't2', text: 'Task #1 is filed.', done: true, seq: 4 }] } });
    const later: (() => void)[] = [];
    let landed: Promise<void> = Promise.resolve();
    const on = repoEvents(s, { say: () => undefined, sentHere: () => true, afterTurn: (then) => { later.push(then); }, reposChanged: () => undefined, rechat: () => undefined, listed: here, switchRepo: () => {
      s.set({ attached: { ...s.state().attached, repo: folder, folder }, screen: { ...s.state().screen, lines: [{ kind: 'note', text: 'repo: Spring Sale', seq: 10 }] } });
      landed = Promise.resolve();
      return landed;
    } });
    on(filed);
    for (const then of later) then();
    await landed;
    await Promise.resolve();
    const lines = s.state().screen.lines;
    expect(lines.map((l) => l.kind)).toEqual(['note', 'you', 'reply']);
    expect(lines.filter((l) => l.kind === 'reply' && l.text === 'Task #1 is filed.').length).toBe(1);
  });
});

// The owner, 2026-10-13: two windows were started in a folder that was then removed — one went to the folder added
// next, the other kept the removed folder's chat under a sidebar listing only the new one. The chat follows the sidebar.
describe('the chat follows the sidebar', () => {
  const follow = async (e: Stamped, listed: readonly string[]): Promise<{ readonly moved: readonly string[]; readonly said: readonly string[] }> => {
    const moved: string[] = [];
    const said: string[] = [];
    const on = repoEvents(createSession(props, { cols: 100, rows: 30 }), {
      say: (text) => { said.push(text); },
      switchRepo: (path) => { moved.push(path); return Promise.resolve(); },
      sentHere: () => false,
      afterTurn: () => undefined,
      reposChanged: () => undefined,
      rechat: () => undefined,
      listed: () => Promise.resolve(listed.map((repo) => ({ repo }))),
    });
    on(e);
    await new Promise((settled) => setTimeout(settled, 0));
    return { moved, said };
  };
  const mine: Stamped = { ...left, path: '/a', name: 'a', removed: true, repo: '/a' };
  const joined = (path: string): Stamped => ({ type: 'repo.joined', path, name: path.slice(1), seq: 2, at: 2 });

  it('moves to the first folder listed when its own leaves, and says so', async () => {
    expect(await follow(mine, ['/d', '/e'])).toEqual({ moved: ['/d'], said: ['a is out of the sidebar — this chat is d\'s now'] });
  });

  it('moves to the folder that joins while its own is out of the sidebar', async () => {
    expect(await follow(joined('/e'), ['/d', '/e'])).toEqual({ moved: ['/e'], said: ['a is out of the sidebar — this chat is e\'s now'] });
  });

  it('stays where its folder is listed, where the sidebar lists none, and for a set-aside', async () => {
    expect((await follow(joined('/d'), ['/a', '/d'])).moved).toEqual([]);
    expect((await follow(mine, [])).moved).toEqual([]);
    expect((await follow({ ...mine, label: 'a (until 14 Sep)' }, ['/d'])).moved).toEqual([]);
  });
});

// Item 17: the daemon grew the folder's attachment into the repo in place (`kept`) and files the line in its own turn. The
// window promises no send and sends nothing; it attaches to the grown folder once the turn on screen has ended.
describe('a folder grown into a repo in place, heard by the client standing in it', () => {
  it('promises nothing, sends nothing, and re-attaches only once the turn on screen is over', () => {
    const at = process.cwd();
    const moved: string[] = [], after: (() => void)[] = [];
    called.length = 0;
    const said = heard({ type: 'repo.initialised', folder: at, files: 0, ignored: false, how: 'card', kept: true, seq: 1, at: 1, repo: '/a' }, { switchRepo: (path) => { moved.push(path); return Promise.resolve(); }, afterTurn: (then) => { after.push(then); } });
    const before = [...moved];
    for (const then of after) then();
    expect({ said: said.map((x) => x.text), before, after: moved, runs: called.filter((m) => m === 'turn.run').length }).toEqual({ said: [`${at} is a git project now — Briefy made its first commit (0 files)`], before: [], after: [`add ${at}`], runs: 0 });
  });

  // …and one found by hand says only what happened: the attach comes after the turn, so it is not said to have happened.
  it('says a folder grown by hand is a repo now, and no more', () => {
    const at = process.cwd();
    expect(heard({ type: 'repo.initialised', folder: at, files: 0, ignored: false, how: 'hand', kept: true, seq: 1, at: 1, repo: '/a' }).map((x) => x.text)).toEqual([`${at} is a git repo now`]);
  });
});

describe('the chat’s plan, as its CLI says it', () => {
  it('is kept with the chat it belongs to and asks the daemon for nothing; a room’s refusal, which names no reset, is not the plan’s', () => {
    const front = { id: 'fake:a', model: 'a', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, allowanceAdapter: 'agent-x' };
    const s = createSession({ ...props, fronts: { chosen: true, fronts: [front, { ...front, id: 'fake:b', allowanceAdapter: 'agent-y' }], roles: [] } }, { cols: 100, rows: 30 });
    const on = repoEvents(s, { say: () => undefined, switchRepo: () => Promise.resolve(), sentHere: () => false, afterTurn: () => undefined, reposChanged: () => undefined, rechat: () => undefined, listed: here });
    const said: Stamped = { type: 'worker.quota', adapter: 'agent-x', status: 'allowed', utilization: 0.3, resetsAt: null, window: 'five_hour', seq: 4, at: 7, repo: '/a' };
    const kept = (): readonly unknown[] => s.state().extra.fronts?.fronts.map((f) => f.heard) ?? [];
    called.length = 0;
    on(said);
    expect(kept()).toEqual([undefined, undefined]);
    on({ ...said, chat: true });
    expect(kept()).toEqual([[{ status: 'allowed', utilization: 0.3, resetsAt: null, window: 'five_hour', at: 7 }], undefined]);
    expect(called).toEqual([]);
  });
});
