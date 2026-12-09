// The rename box, the tell box (task row 113; the owner, 2026-10-09: "rename should also happen through a modal") and the
// branch box (task row 123): `+`'s box asking one line about a task — your name for it, filled with the one it has or one
// to take, words to tell it, or the branch it lands on, filled with the one it lands on now — where `^A ,` and the row
// menu's `rename it` and `tell it something` left a half-written `/rename` or `/tell` in the composer. Enter asks the
// daemon; the box closes on its answer and says it — and asks again what it was opened from, the merge box — or keeps
// your line with why not. And the folder box (task row 127): with the daemon on another machine, the path of a folder to
// add there — where the line was left in the composer to finish — run as the picker runs a folder it was given.
import { renameFill } from '../core/task-name.js';
import { confirmOf } from '../ui/confirm.js';
import { ADD_FOLDER } from '../ui/keymap-cockpit.js';
import { TASK, type LineBox, type NewPick } from '../ui/new-form.js';
import { operationOf } from '../ui/command-form.js';
import type { Session } from './session.js';

type TaskBox = Exclude<LineBox, { readonly kind: 'folder' }>;
type FolderBox = Extract<LineBox, { readonly kind: 'folder' }>;

/** The box on its task, with nothing pending; `refused` where there is a why. */
const boxOn = (box: LineBox, refused?: string): NewPick => ({ on: TASK, offers: [], model: 0, effort: 0, line: box, ...(refused === undefined ? {} : { refused }) });

/** What the box opens filled with: the name it has or one to take, the branch it lands on now, or nothing to tell. */
const fillOf = (s: Session, box: LineBox): string => {
  if (box.kind === 'folder') return '';
  const task = s.state().tree.tasks[box.taskId];
  if (box.kind === 'rename') return renameFill(task);
  return box.kind === 'into' ? (task?.landsOn ?? '') : '';
};

export const openLine = (s: Session, box: LineBox): void => {
  s.patch({ newTask: fillOf(s, box), newPick: boxOn(box) });
};

/** What a box with nothing typed in it says, where it may not be sent empty. */
const EMPTY: Readonly<Record<TaskBox['kind'], string | null>> = { rename: null, tell: 'type what to tell it first', into: 'type the branch it should land on' };

/** The daemon asked: your name, your words, or the branch. */
const askOf = (s: Session, box: TaskBox, words: string): ReturnType<Session['props']['client']['call']> => {
  if (box.kind === 'rename') return s.props.client.call('task.rename', { taskId: box.taskId, name: words });
  return box.kind === 'into' ? s.props.client.call('task.into', { taskId: box.taskId, branch: words }) : s.props.client.call('task.tell', { taskId: box.taskId, text: words });
};

const DONE: Readonly<Record<TaskBox['kind'], string>> = { rename: 'renamed', tell: 'told', into: 'lands elsewhere now' };

/** Keep a guided action's success on its visible source form instead of behind the modal. */
const showCommandResult = (s: Session, box: TaskBox, message: string): void => {
  const form = s.state().ui.commandForm;
  if (form === undefined || form === null || operationOf(form)?.handoff !== box.kind || form.values['task'] !== box.taskId) return;
  s.patch({ commandForm: { ...form, completed: true, message, bad: false } });
};

/** Enter on the folder box: the path, added through `/repo add` as the picker adds the folder it was given — the box
 *  closes, and the daemon's answer lands in the conversation as it does for any folder added. An empty Enter says so. */
const folderFromBox = (s: Session, runLine: (text: string) => void, box: FolderBox, path: string): void => {
  if (path === '') {
    s.patch({ newPick: boxOn(box, `type a folder's path on ${box.host}`) });
    return;
  }
  s.patch({ newTask: null });
  runLine(`${ADD_FOLDER}${path}`);
};

/** Enter on the box: the name — none gives back the number — the words or the branch, sent; the box closes on the answer
 *  and says it, or keeps your line with the refusal. Words to tell and a branch are never empty: an empty Enter says so
 *  and sends nothing. A box opened from the merge box asks it again, now about the branch you named. */
export const lineFromBox = (s: Session, o: { readonly say: (text: string) => void; readonly runLine: (text: string) => void }, box: LineBox, text: string): void => {
  const words = text.trim();
  if (box.kind === 'folder') {
    folderFromBox(s, o.runLine, box, words);
    return;
  }
  const empty = EMPTY[box.kind];
  if (empty !== null && words === '') {
    s.patch({ newPick: boxOn(box, empty) });
    return;
  }
  s.patch({ newPick: { ...boxOn(box), opening: true } });
  void askOf(s, box, words).then((r) => {
    const open = s.state().ui.newPick?.line;
    if (open?.kind === 'folder' || open?.taskId !== box.taskId) return;
    if (!r.ok) {
      s.patch({ newPick: boxOn(box, r.error) });
      return;
    }
    s.patch({ newTask: null });
    const message = typeof r.value === 'string' ? r.value : `#${box.taskId} ${DONE[box.kind]}`;
    showCommandResult(s, box, message);
    o.say(message);
    const again = box.then === undefined ? null : confirmOf(box.then, { tasks: s.state().tree.tasks, auto: s.state().ui.profile === 'full-auto' });
    if (again !== null) s.patch({ confirm: again });
  });
};
