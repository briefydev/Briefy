import { describe, expect, it } from 'vitest';
import type { Stamped } from './events.js';
import { err, ok } from './result.js';
import { lastUndo, putEach } from './undo.js';
import { CLI_OWN_WORK } from './words.js';

const merged: Stamped = { type: 'task.merged', taskId: '3', branch: 'briefy/task-3', files: [], auto: false, seq: 5, at: 5 };
const killed: Stamped = { type: 'task.failed', taskId: '4', message: 'killed by you', seq: 6, at: 6 };
const forgotten: Stamped = { type: 'memory.forgotten', id: 7, kind: 'rule', text: 'tables over prose', here: false, seq: 7, at: 7 };
const reviewed: Stamped = { type: 'task.reviewed', taskId: '2', reviewTaskId: '9', adapter: 'raw-openai', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: 8, at: 8 };

describe('undo', () => {
  it('takes back the last thing that changed something, newest first', () => {
    const undo = lastUndo([merged, killed]);
    expect(undo).toMatchObject({ kind: 'call', method: 'task.resume', params: { taskId: '4' } });
  });

  it('says what undoing a merge will do before it does it', () => {
    const undo = lastUndo([merged]);
    expect(undo.kind === 'call' && undo.method).toBe('task.revert');
    expect(undo.kind === 'call' && undo.confirm).toContain('is reverted on top of your branch; nothing is rewritten');
  });

  // A goal lands by itself at full auto, so a merge nobody confirmed has its way back: as a task's, a revert on top.
  it('takes back a goal’s merge Briefy made, with the tasks it carried, and names one it made no commit of', () => {
    const goal: Stamped = { type: 'goal.merged', goalId: 'g2', branch: 'goal/g2', sha: 'abc', into: 'main', carried: ['5', '6'], seq: 9, at: 9 };
    expect(lastUndo([merged, goal])).toEqual({ kind: 'call', method: 'task.revert', params: { taskId: 'g2' }, says: 'undo the merge of goal g2 and its 2 tasks',
      confirm: 'Undo the merge of goal g2 and its 2 tasks? What it landed is reverted on top of main; nothing is rewritten.' });
    // Taken back, it is spent: the merge before it is next.
    const back: Stamped = { type: 'goal.reverted', goalId: 'g2', branch: 'goal/g2', summary: '', tasks: ['5', '6'], seq: 10, at: 10 };
    expect(lastUndo([merged, goal, back])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
    // Through its pull request, or by a Briefy that kept no commit: no revert here, said, and nothing older is reached.
    const remote: Stamped = { type: 'goal.merged', goalId: 'g2', branch: 'goal/g2', into: 'main', seq: 9, at: 9 };
    expect(lastUndo([merged, remote])).toEqual({ kind: 'none', says: 'goal g2 landed with no commit Briefy made here — through its pull request, or before Briefy kept one — so take it back where it landed', short: 'the merge of goal g2, which ^Z cannot take back' });
    // One that landed nothing changed nothing, so it is no step: `^Z` passes over it to the merge before.
    expect(lastUndo([merged, { ...goal, sha: '', nothing: true }])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
    // A landing that moved none of its tasks says no count.
    expect(lastUndo([{ ...goal, carried: [] }])).toMatchObject({ says: 'undo the merge of goal g2', confirm: 'Undo the merge of goal g2? What it landed is reverted on top of main; nothing is rewritten.' });
  });

  it('offers a merge taken back no second time, and the change before it instead', () => {
    const reverted: Stamped = { type: 'task.reverted', taskId: '3', branch: 'briefy/task-3', summary: '', seq: 7, at: 7 };
    expect(lastUndo([merged, reverted])).toEqual({ kind: 'none', says: 'nothing to undo' });
    expect(lastUndo([killed, merged, reverted])).toMatchObject({ method: 'task.resume' });
    expect(lastUndo([merged, reverted, { ...merged, seq: 8, at: 8 }])).toMatchObject({ method: 'task.revert' });
  });

  it('puts a forgotten memory back in the words it said', () => {
    expect(lastUndo([forgotten])).toMatchObject({ kind: 'call', method: 'memory.restore', params: { text: 'tables over prose', kind: 'rule', here: false } });
  });

  // Only what the user did is theirs to take back: Briefy keeping its own notes is no step of theirs.
  it('passes over a memory Briefy forgot by itself, and an old one forgotten with no line in the chat', () => {
    const goal: Stamped = { type: 'goal.merged', goalId: 'g4', branch: 'goal/g4', sha: 'abc', into: 'main', auto: false, carried: [], seq: 9, at: 9 };
    const scanned = (id: number, seq: number): Stamped => ({ type: 'memory.forgotten', id, kind: 'project', text: `files by type: md ${String(id)}`, here: true, quiet: true, by: 'briefy', seq, at: seq });
    expect(lastUndo([merged, goal, scanned(1, 10), scanned(2, 11)])).toMatchObject({ method: 'task.revert', params: { taskId: 'g4' } });
    const back: Stamped = { type: 'goal.reverted', goalId: 'g4', branch: 'goal/g4', summary: '', tasks: [], seq: 12, at: 12 };
    expect(lastUndo([merged, goal, scanned(1, 10), scanned(2, 11), back])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
    // Before `by` was kept: a quiet forget was Briefy's or the settings dialog's, and any other wrote a line of the user's.
    expect(lastUndo([merged, { ...forgotten, quiet: true }])).toMatchObject({ params: { taskId: '3' } });
    expect(lastUndo([merged, { ...forgotten, quiet: true, by: 'user' }])).toMatchObject({ method: 'memory.restore', seq: 7 });
  });

  // A restore leaves no record of its own: its answer uses the step up, done or already so, and a refusal keeps it.
  it('goes on to the step before a forget once its restore answered, and keeps the forget after a refusal', () => {
    const answered = (o: { readonly ok: boolean }): Stamped => ({ type: 'undo.answered', step: 7, ok: o.ok, at: 8, seq: 8 });
    expect(lastUndo([merged, forgotten, answered({ ok: false })])).toMatchObject({ method: 'memory.restore' });
    expect(lastUndo([merged, forgotten, answered({ ok: true })])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
  });

  // A stop that says who asked is read by that alone: the words Briefy writes are never a second source.
  it('restarts only a stop you asked for, by who asked where the stop says, and by its words where it does not', () => {
    const by = (who: 'user' | 'goal' | 'undo' | 'briefy', message = 'killed by you'): Stamped => ({ ...killed, message, stop: { by: who } });
    expect(lastUndo([merged, by('briefy')])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
    expect(lastUndo([merged, by('goal')])).toMatchObject({ method: 'task.revert' });
    expect(lastUndo([merged, by('undo')])).toMatchObject({ method: 'task.revert' });
    expect(lastUndo([merged, by('user', 'closed: removed from the crew')])).toMatchObject({ method: 'task.resume', params: { taskId: '4' } });
    expect(lastUndo([merged, killed])).toMatchObject({ method: 'task.resume', params: { taskId: '4' } });
  });

  it('offers no restart of a stop the task has come back from, however it was resumed', () => {
    const resumed: Stamped = { type: 'task.resumed', taskId: '4', seq: 9, at: 9 };
    expect(lastUndo([merged, killed, resumed])).toMatchObject({ method: 'task.revert' });
    expect(lastUndo([merged, killed, resumed, { ...killed, seq: 10, at: 10 }])).toMatchObject({ method: 'task.resume', params: { taskId: '4' } });
  });

  // `/kill g4` is one step of yours: the goal is named once, with what the next press reaches, and its parts' stops are
  // not yours to restart one by one. Nothing brings a dropped goal back, so the name is used up once said.
  it('names a goal you dropped as one step, and goes on to the step before it once said', () => {
    const dropped: Stamped = { type: 'goal.dropped', goalId: 'g4', reason: 'stopped by you', by: 'user', seq: 11, at: 11 };
    const part = (taskId: string, seq: number): Stamped => ({ type: 'task.failed', taskId, message: 'killed by you: stopped from the board', stop: { by: 'goal' }, seq, at: seq });
    const stopped = [merged, dropped, part('5', 12), part('6', 13)];
    const first = lastUndo(stopped);
    expect(first).toMatchObject({ kind: 'none', seq: 11 });
    expect(first.says).toBe('goal g4 was dropped (stopped by you), and nothing takes that back: a dropped goal takes no new work, so neither /resume g4 nor /resume of one of its tasks brings any of it back — send what is left of it again as a new line. The next ^Z goes on to: undo the merge of #3');
    const said: Stamped = { type: 'undo.answered', step: 11, ok: true, seq: 14, at: 14 };
    expect(lastUndo([...stopped, said])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
    expect(lastUndo([merged, { ...dropped, by: 'briefy' }, part('5', 12)])).toMatchObject({ method: 'task.revert' });
  });

  // `/kill g3 g4` stops two goals in a row: each is named once, the one before it in short, never its whole paragraph.
  it('names goals dropped in a row one at a time, each naming the step before it in short', () => {
    const drop = (goalId: string, seq: number): Stamped => ({ type: 'goal.dropped', goalId, reason: 'stopped by you', by: 'user', seq, at: seq });
    const said = (step: number, seq: number): Stamped => ({ type: 'undo.answered', step, ok: true, seq, at: seq });
    const head = (goalId: string): string => `goal ${goalId} was dropped (stopped by you), and nothing takes that back: a dropped goal takes no new work, so neither /resume ${goalId} nor /resume of one of its tasks brings any of it back — send what is left of it again as a new line. The next ^Z goes on to: `;
    const stopped = [merged, drop('g3', 11), drop('g4', 12)];
    expect(lastUndo(stopped)).toMatchObject({ kind: 'none', seq: 12, says: `${head('g4')}goal g3, dropped too` });
    expect(lastUndo([...stopped, said(12, 13)])).toMatchObject({ kind: 'none', seq: 11, says: `${head('g3')}undo the merge of #3` });
    expect(lastUndo([...stopped, said(12, 13), said(11, 14)])).toMatchObject({ method: 'task.revert', params: { taskId: '3' } });
    const remote: Stamped = { type: 'goal.merged', goalId: 'g2', branch: 'goal/g2', into: 'main', seq: 10, at: 10 };
    expect(lastUndo([remote, drop('g4', 12)]).says).toBe(`${head('g4')}the merge of goal g2, which ^Z cannot take back`);
  });

  it('offers no merge that landed nothing', () => {
    expect(lastUndo([killed, { ...merged, seq: 7, at: 7, nothing: true }])).toMatchObject({ method: 'task.resume' });
  });

  // E7. Leaving a project wrote one row of a config file, so putting the row back is the whole inverse — and
  // where `remove` also gave briefy's own checkouts back, the sentence says which half this is rather than
  // letting the word "undone" imply both.
  it('puts a project that left briefy back in the sidebar, and says what does not come with it', () => {
    // `path`, never `repo`: the bus stamps `repo` with the repo the line was typed in, over whatever the payload
    // put there — so an event field of that name made `^Z` restore the repo you were standing in (R27).
    const archived: Stamped = { type: 'repo.left', path: '/Users/dev/code/p-map', name: 'p-map', removed: false, worktrees: 0, bytes: 0, tasks: 4, seq: 10, at: 10, repo: '/Users/dev/code/notes' };
    expect(lastUndo([archived])).toEqual({ kind: 'call', method: 'repo.restore', params: { path: '/Users/dev/code/p-map' }, says: 'put p-map back in the sidebar', confirm: '' });
    const removed = lastUndo([{ ...archived, removed: true, worktrees: 3, bytes: 1, seq: 11, at: 11 }]);
    expect(removed.kind === 'call' && removed.says).toBe('put p-map back in the sidebar — its worktrees stay given back');
    // Nothing to confirm: neither direction opens a path on disk.
    expect(removed.kind === 'call' && removed.confirm).toBe('');
    // A set-aside hidden from `/repo` (M7): what comes back is a line of `/repo`, and the sentence says which.
    const hidden = lastUndo([{ ...archived, path: '/Users/dev/code/p-map@3fa85f64', label: 'p-map (until 14 Sep)', seq: 12, at: 12 }]);
    expect(hidden.kind === 'call' && hidden.says).toBe('list p-map (until 14 Sep) in /repo again');
  });

  // Task row 104: leaving started the folder's chat again, and said where it began before — `^Z` hands that back, so
  // the row and the conversation come back together. An older daemon's leave cleared nothing and says nothing.
  it('brings the chat back with the row where leaving cleared it', () => {
    const left: Stamped = { type: 'repo.left', path: '/Users/dev/code/p-map', name: 'p-map', removed: true, worktrees: 0, bytes: 0, tasks: 4, chat: 812, seq: 10, at: 10, repo: '/Users/dev/code/p-map' };
    expect(lastUndo([left])).toEqual({ kind: 'call', method: 'repo.restore', params: { path: '/Users/dev/code/p-map', chat: 812 }, says: 'put p-map back in the sidebar, with its chat — its worktrees stay given back', confirm: '' });
    expect(lastUndo([{ ...left, chat: 0, removed: false }])).toMatchObject({ params: { path: '/Users/dev/code/p-map', chat: 0 }, says: 'put p-map back in the sidebar, with its chat' });
    // Its row back is the leave spent: a second ^Z put the chat back again over any /clear made since (the review).
    const back: Stamped = { type: 'repo.joined', path: '/Users/dev/code/p-map', name: 'p-map', seq: 11, at: 11, repo: '/Users/dev/code/p-map' };
    expect(lastUndo([left, back])).toEqual({ kind: 'none', says: 'nothing to undo' });
    expect(lastUndo([left, { ...back, path: '/Users/dev/code/other' }]).kind).toBe('call');
  });

  // A set-aside (`renew.ts`) is undone by the same move the other way; a repo that moved or came back is already
  // where it should be, so `^Z` walks past those.
  it('brings a set-aside back to its folder, and leaves a repo that moved or came back alone', () => {
    const aside: Stamped = { type: 'repo.renewed', path: '/Users/dev/code/f_0', previous: '/Users/dev/code/f_0@3fa85f64', name: 'f_0', label: 'f_0 (until 14 Sep)', tasks: 5, facts: 37, how: 'new', seq: 12, at: 12 };
    expect(lastUndo([aside])).toEqual({ kind: 'call', method: 'repo.renew.undo', params: { path: '/Users/dev/code/f_0', previous: '/Users/dev/code/f_0@3fa85f64' }, says: "keep the old f_0's tasks and notes for this folder", confirm: '', seq: 12 });
    expect(lastUndo([{ ...aside, how: 'moved', from: 'todo', seq: 13, at: 13 }]).kind).toBe('none');
    expect(lastUndo([{ ...aside, how: 'back', seq: 14, at: 14 }]).kind).toBe('none');
  });

  it('refuses rather than guesses, and says why', () => {
    // A review changes nothing, so it is no step: alone in the log there is nothing to undo.
    expect(lastUndo([reviewed])).toEqual({ kind: 'none', says: 'nothing to undo' });
    expect(lastUndo([])).toEqual({ kind: 'none', says: 'nothing to undo' });
    // A task that failed on its own is not something you did: there is nothing of yours to take back.
    expect(lastUndo([{ type: 'task.failed', taskId: '5', message: 'the worker died', seq: 9, at: 9 }])).toEqual({ kind: 'none', says: 'nothing to undo' });
  });

  // Setup and the start have no card, so `^Z` takes a line you sent back whole — and the stop it makes is spent, so a
  // second `^Z` never restarts what the first one stopped.
  it('takes back a line you sent whole, once, and never restarts the stop it made', () => {
    const line = { id: 'r1:t3', text: 'make a reel and a poster for the coffee cart' };
    const created = (taskId: string, seq: number): Stamped => ({ type: 'task.created', taskId, brief: `brief ${taskId}`, compiled: null, line, seq, at: seq });
    const filed = [created('3', 20), created('4', 21)];
    expect(lastUndo(filed)).toMatchObject({ kind: 'call', method: 'line.undo', params: { line: 'r1:t3', tasks: ['3', '4'] }, confirm: 'Take back your line “make a reel and a poster for the coffee cart”? #3 and #4 stop.' });
    const stop = (taskId: string, seq: number): Stamped => ({ type: 'task.failed', taskId, message: 'killed by you: taken back', seq, at: seq });
    // The stops may land on either side of `line.undone`: neither is offered as a restart, and the line is not offered again.
    const after: Stamped[] = [...filed, stop('3', 22), { type: 'line.undone', line: 'r1:t3', tasks: ['3', '4'], seq: 23, at: 23 }, stop('4', 24)];
    const methods = [lastUndo(after), lastUndo([merged, ...after])].map((u) => (u.kind === 'call' ? u.method : u.says));
    expect(methods).toEqual(['nothing to undo', 'task.revert']);
    // A task of the line you stopped yourself with /kill: ^Z takes the line back, never restarts it (cards2-6).
    expect(lastUndo([...filed, stop('4', 22)])).toMatchObject({ kind: 'call', method: 'line.undo', params: { line: 'r1:t3', tasks: ['3', '4'] } });
  });

  // The walk, 2026-11-30: a dropped file's mention is a temp path; the card quotes the person's words, each file by its name.
  it('quotes a dropped file by its name, not its path', () => {
    const line = { id: 'r1:t7', text: '@/private/tmp/drop-501/-Users-me-Movies/shop.mov @~/Downloads/logo.png make a reel, mail me@x.io' };
    const undo = lastUndo([{ type: 'task.created', taskId: '1', brief: 'b', compiled: null, line, seq: 50, at: 50 }]);
    const confirm = undo.kind === 'call' ? undo.confirm : '';
    expect(confirm).toBe('Take back your line “@shop.mov @logo.png make a reel, mail me@x.io”? #1 stops.');
    expect(confirm.split('/').length).toBe(1);
    const spaced = lastUndo([{ type: 'task.created', taskId: '2', brief: 'b', compiled: null, line: { id: 'r1:t8', text: 'cut @"~/Movies/my shop.mov" short' }, seq: 51, at: 51 }]);
    expect(spaced.kind === 'call' ? spaced.confirm : '').toBe('Take back your line “cut @my shop.mov short”? #2 stops.');
  });

  // A project made for a line with no card is taken back with the line, in the one confirm.
  it('takes back the project a line made with the line, said in its confirm', () => {
    const line = { id: 'r1:t5', text: 'make a reel' };
    const made = { folder: '/m/Spring Sale', place: 'Movies › Briefy › Spring Sale', copies: [{ at: 'Footage/a.mov', source: '/d/a.mov', bytes: 6 }], ignore: '' };
    const birth: Stamped = { type: 'repo.initialised', folder: made.folder, files: 1, ignored: true, how: 'card', made: { place: made.place, line: 'make a reel', asked: 'h', key: line.id, copies: made.copies, ignore: '' }, seq: 30, at: 30 };
    const filed: Stamped = { type: 'task.created', taskId: '1', brief: 'make a reel', compiled: null, line, seq: 31, at: 31 };
    expect(lastUndo([birth, filed])).toMatchObject({ method: 'line.undo', params: { line: line.id, tasks: ['1'], made }, confirm: 'Take back your line “make a reel”? #1 stops, and Briefy takes back the folder it made, with its safety net and the copies. Your originals stay where they are.' });
  });

  // The read of #552: copies kept for a line are said in its confirm, and a line whose work never started (stopped after
  // the copy commit) is still its own ^Z.
  it('says the copies a line dropped in, and reaches a line that filed nothing', () => {
    const line = { id: 'r1:t7', text: 'cut a short from these' };
    const copied: Stamped = { type: 'files.copied', folder: '/m/Opening', commit: 'c1', files: [{ at: 'Footage/a.mov', source: '/d/a.mov', bytes: 6 }, { at: 'Footage/b.mov', source: '/d/b.mov', bytes: 6 }], line, seq: 50, at: 50 };
    const filed: Stamped = { type: 'task.created', taskId: '2', brief: 'cut a short', compiled: null, line, seq: 51, at: 51 };
    expect(lastUndo([copied, filed])).toMatchObject({ method: 'line.undo', params: { line: line.id, tasks: ['2'] }, confirm: 'Take back your line “cut a short from these”? #2 stops, and the 2 copies it made go, with the commit that keeps them. Your originals stay where they are.' });
    expect(lastUndo([copied])).toMatchObject({ method: 'line.undo', params: { line: line.id, tasks: [] }, confirm: 'Take back your line “cut a short from these”? nothing was started, and the 2 copies it made go, with the commit that keeps them. Your originals stay where they are.' });
    const undone: Stamped = { type: 'line.undone', line: line.id, tasks: [], seq: 52, at: 52 };
    expect(lastUndo([copied, undone])).toEqual({ kind: 'none', says: 'nothing to undo' });
    // Copies that came with other words under the same id take none of the first line's tasks with them.
    const other: Stamped = { ...copied, line: { id: line.id, text: 'other words' }, seq: 53, at: 53 };
    expect(lastUndo([filed, other])).toMatchObject({ method: 'line.undo', params: { line: line.id, tasks: [] } });
  });

  it('takes back the safety net Briefy set up for a line with it, said in its confirm', () => {
    const line = { id: 'r1:t6', text: 'add a README' };
    const birth: Stamped = { type: 'repo.initialised', folder: '/d/site', files: 3, ignored: true, how: 'card', kept: true, setup: { line: line.id, ignore: '.DS_Store\n' }, seq: 40, at: 40 };
    const filed: Stamped = { type: 'task.created', taskId: '1', brief: 'add a README', compiled: null, line, seq: 41, at: 41 };
    expect(lastUndo([birth, filed])).toMatchObject({ params: { born: { folder: '/d/site', ignore: '.DS_Store\n' } }, confirm: 'Take back your line “add a README”? #1 stops, and the safety net goes: its .git folder and the .gitignore Briefy wrote. Your files stay as they are.' });
  });

  // Walk 8, 2026-12-08: "rename the app to Tabby everywhere" changed eight files, and taking it back took eight ^Z.
  describe('a turn’s files', () => {
    /** A file the chat changed in turn `turnId` of run `run`: `kept` null where the turn made it. */
    const edit = (seq: number, name: string, o: { readonly turnId?: string; readonly run?: string; readonly kept?: string | null } = {}): Extract<Stamped, { type: 'chat.edited' }> =>
      ({ type: 'chat.edited', turnId: o.turnId ?? 't2', run: o.run ?? 'r1', path: `/p/${name}`, id: `c${String(seq)}`, kept: o.kept === undefined ? `/home/edits/c${String(seq)}` : o.kept, seq, at: seq });
    const put = (e: Extract<Stamped, { type: 'chat.edited' }>): { readonly path: string; readonly id: string; readonly kept: string | null } => ({ path: e.path, id: e.id, kept: e.kept });
    const back = (e: Extract<Stamped, { type: 'chat.edited' }>, seq: number): Stamped => ({ type: 'chat.unedited', path: e.path, id: e.id, seq, at: seq });

    it('go back in one step, newest first, and the next ^Z reaches the turn before', () => {
      const before = edit(10, 'old.md', { turnId: 't1' });
      const [a, b, c, d] = [edit(20, 'a.js'), edit(21, 'b.js'), edit(22, 'c.js'), edit(23, 'd.js')];
      const tail = [before, a, b, c, d];
      expect(lastUndo(tail)).toEqual({
        kind: 'call',
        method: 'chat.unedit',
        params: { files: [put(d), put(c), put(b), put(a)] },
        says: 'put 4 files back as they were before the chat changed them (a.js, b.js, c.js and 1 more)',
        confirm: 'Put 4 files back as they were before the chat changed them (a.js, b.js, c.js and 1 more)? Anything changed in them since is lost too.',
      });
      const spent = [...tail, back(d, 30), back(c, 31), back(b, 32), back(a, 33)];
      expect(lastUndo(spent)).toMatchObject({ params: put(before), says: 'put old.md back as it was before the chat changed it' });
      // One that could not go back is all the next ^Z offers, in its own words.
      expect(lastUndo([...tail, back(d, 30), back(b, 31), back(a, 32)])).toMatchObject({ params: put(c), confirm: 'Put c.js back as it was before the chat changed it? Anything changed in it since is lost too.' });
    });

    it('says which it removes: the ones the turn made', () => {
      const [a, b, c] = [edit(20, 'a.js'), edit(21, 'new.js', { kept: null }), edit(22, 'more.js', { kept: null })];
      expect(lastUndo([a, b, c])).toMatchObject({ says: "take back the chat's changes to 3 files: 1 goes back as it was and 2 it made are removed (a.js, new.js, more.js)" });
      expect(lastUndo([b, c])).toMatchObject({ params: { files: [put(c), put(b)] }, says: 'remove 2 files the chat made (new.js, more.js)' });
    });

    it('keeps one file’s own words where the turn changed it twice, and puts it back to before the first', () => {
      const [first, second] = [edit(20, 'a.js'), edit(21, 'a.js')];
      expect(lastUndo([first, second])).toMatchObject({ params: { files: [put(second), put(first)] }, says: 'put a.js back as it was before the chat changed it' });
      const [made, then] = [edit(20, 'n.js', { kept: null }), edit(21, 'n.js')];
      expect(lastUndo([made, then])).toMatchObject({ params: { files: [put(then), put(made)] }, says: 'remove n.js, which the chat made' });
    });

    // A turn's number starts over with every run of the chat and in every folder's chat: `t1` twice is two turns.
    it('never joins another run’s turn of the same number, nor an edit that names no run', () => {
      const [yesterday, today] = [edit(20, 'a.js', { turnId: 't1', run: 'r0' }), edit(21, 'b.js', { turnId: 't1', run: 'r1' })];
      expect(lastUndo([yesterday, today])).toMatchObject({ params: put(today), says: 'put b.js back as it was before the chat changed it' });
      const [old, older] = [{ ...edit(21, 'b.js'), run: undefined }, { ...edit(20, 'a.js'), run: undefined }];
      expect(lastUndo([older, old])).toMatchObject({ params: put(old) });
    });

    it('stops at anything else ^Z would take back, so the order is the one the presses had', () => {
      const [a, b, c] = [edit(20, 'a.js'), edit(22, 'b.js'), edit(23, 'c.js')];
      const ran: Stamped = { type: 'chat.ran', turnId: 't2', id: 's1', command: 'npm run format', root: '/p', changed: 2, seq: 21, at: 21 };
      expect(lastUndo([a, ran, b, c])).toMatchObject({ params: { files: [put(c), put(b)] } });
      expect(lastUndo([a, ran, b, c, back(c, 30), back(b, 31)])).toMatchObject({ method: 'chat.unrun' });
      // A command the CLI began on its own is named as such, never as the user's line.
      expect(lastUndo([{ ...ran, cliOwn: true }])).toMatchObject({ says: `take back “npm run format”, which ${CLI_OWN_WORK} ran: 2 files go back as they were before it ran` });
      // What has no undo of its own is no stop: a task that failed mid-turn splits nothing.
      const failed: Stamped = { type: 'task.failed', taskId: '9', message: 'tests failed', seq: 21, at: 21 };
      expect(lastUndo([a, failed, b, c])).toMatchObject({ params: { files: [put(c), put(b), put(a)] } });
      // Nor does another task's review that lands mid-turn: the turn goes back whole.
      expect(lastUndo([a, { ...reviewed, seq: 21, at: 21 }, b, c])).toMatchObject({ params: { files: [put(c), put(b), put(a)] } });
    });

    // Every task is reviewed on another model, so a review lands after nearly anything: `^Z` stopped there for good.
    it('passes over a review to what came before it: the chat’s edit, and a merge with its confirm', () => {
      const a = edit(20, 'a.js', { turnId: 't1' });
      expect(lastUndo([a, { ...reviewed, seq: 21, at: 21 }])).toMatchObject({ method: 'chat.unedit', params: put(a) });
      expect(lastUndo([merged, { ...reviewed, taskId: '3', seq: 6, at: 6 }])).toMatchObject({ method: 'task.revert', params: { taskId: '3' }, confirm: 'Undo the merge of #3? What it landed is reverted on top of your branch; nothing is rewritten.' });
    });

    it('puts each back through the one-file door, and names what could not go with what did', () => {
      const seen: unknown[] = [];
      const door = (file: unknown) => { seen.push(file); return file === 'gone' ? err('the copy of b.js is gone, so it cannot be put back') : ok(`/p/${String(file)}`); };
      expect(putEach({ files: ['c.js', 'a.js'] }, door)).toEqual(ok('/p/c.js, /p/a.js'));
      expect(putEach({ files: ['c.js', 'gone', 'a.js'] }, door)).toEqual(err('2 of 3 files went back; not put back: the copy of b.js is gone, so it cannot be put back'));
      expect(seen).toEqual(['c.js', 'a.js', 'c.js', 'gone', 'a.js']);
      // One file's params go to the door whole, as they always have.
      expect(putEach('solo.js', door)).toEqual(ok('/p/solo.js'));
    });
  });
});
