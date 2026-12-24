import type { CommandSpec } from './command-form.js';
import { choices, operation, pickField, readOperation, reasonField, targetOperation, taskField, textField } from './command-fields.js';

const task = taskField();
const room = taskField('room');
const turn = pickField('turn', 'Turn', 'turn', 'Choose the saved prompt and file changes.');
const cli = pickField('cli', 'CLI', 'cli');
const brief = textField('brief', 'Brief', 'Describe the work to do.');
const handoffs = [
  ['/diff', 'View changes', 'Read the selected task’s changes.', 'diff'],
  ['/report', 'Read report', 'Changes, checks, decisions, cost, and checkout.', 'report'],
  ['/switch', 'Switch model', 'Choose the model and effort in the existing task form.', 'switch'],
  ['/rename', 'Rename task', 'Set a name, or use its number to reset it.', 'rename'],
  ['/tell', 'Send instructions', 'The task reads these at its next checkpoint.', 'tell'],
  ['/into', 'Change landing branch', 'Choose the branch this task will merge into.', 'into'],
  ['/merge', 'Merge task', 'Review its source, landing branch, and checks before merging.', 'merge'],
  ['/pr', 'Open pull request', 'Review the task and destination before pushing its branch.', 'pr'],
  ['/kill', 'Stop task', 'Stop this task now. Its checkout stays.', 'kill'],
  ['/remove', 'Remove task from board', 'Remove its board row and unblock dependent planned work. Reports and changes stay.', 'remove'],
] as const;

/** Only finished work merges, so `/merge`'s list is the finished tasks (walk 7: a bare `/merge` opened a list of every
 *  task, and the next chat lines went into its search). */
const OWN_FIELDS: Readonly<Record<string, ReturnType<typeof taskField>>> = { '/merge': taskField('ready') };
export const WORK_FLOWS: readonly CommandSpec[] = [
  ...handoffs.map(([name, title, detail, handoff]) => ({ name, title, operations: [targetOperation(name, title, detail, { handoff, ...(OWN_FIELDS[name] === undefined ? {} : { fields: [OWN_FIELDS[name]] }) }), ...(name === '/kill' ? [operation('Stop all open tasks', 'Review every affected task before stopping them. Their checkouts stay.', '/kill all')] : [])] })),
  { name: '/drop', title: 'Throw work away', operations: [targetOperation('/drop', 'Throw away', 'Stops it, closes its PR, deletes its branch here and on origin, and removes its checkout; git keeps the last commit. Files no commit has are named first, and deleted only if you say so. Check the target below before continuing.')] },
  { name: '/done', title: 'Check agent work', operations: [operation('Check and review', 'Run this repo’s checks and have another model review the agent’s committed work. The result separates its claims from verified work.', '/done {task}', { fields: [room] })] },
  { name: '/resume', title: 'Resume work', operations: [operation('Resume task', 'Continue from its last checkpoint with these words settled.', '/resume {task} {words}', { fields: [task, textField('words', 'Instructions', 'Optional instructions for continuing.', { optional: true })] })] },
  { name: '/pause', title: 'Pause work', operations: [targetOperation('/pause', 'Pause task', 'Pause at the next checkpoint. A queued task will stay queued until resumed.'), operation('Pause all open tasks', 'Review every affected task before pausing them at their next checkpoint.', '/pause all')] },
  { name: '/first', title: 'Move ahead in queue', operations: [operation('Move task first', 'Start this task when the next slot opens. Running work continues.', '/first {task}', { fields: [taskField('queued')] })] },
  { name: '/recheck', title: 'Run checks again', operations: [targetOperation('/recheck', 'Run checks', 'Run the existing work’s checks on its branch. No new task is filed.')] },
  { name: '/trace', title: 'Task events', operations: [targetOperation('/trace', 'Read events', 'Read the last events, requests, and replies in a reading tab.', { read: true })] },
  { name: '/turns', title: 'Agent turns', operations: [operation('List turns', 'Read prompts, file changes, and which turns were undone.', '/turns {task}', { fields: [room], ...{ read: true } }), operation('Read turn changes', 'Read one saved turn’s diff.', '/turns {task} {turn}', { fields: [room, turn], ...{ read: true } })] },
  { name: '/undo', title: 'Restore files before a turn', operations: [operation('Restore files', 'Restore files to before this turn, including every later turn. Existing file contents are kept by the undo system. Review the turn’s changes first with /turns.', '/undo {task} {turn}', { fields: [room, turn] })] },
  { name: '/again', title: 'Try a turn in another CLI', operations: [operation('Open new agent', 'Start at the saved turn’s beginning with the same prompt. The original agent stays available.', '/again {cli} {task} {turn}', { fields: [room, turn, cli] })] },
  { name: '/race', title: 'Compare worker models', operations: [operation('Start comparison', 'Run this brief on every configured worker model. Each participant uses its selected plan or API route and may spend usage. The best result is chosen by checks and review.', '/race {brief}', { fields: [brief] })] },
  { name: '/every', title: 'Scheduled work', status: '/every', operations: [
    readOperation('Read schedules', '/every'),
    operation('Add schedule', 'The daemon uses its local time zone. Work first runs at the next matching time, never immediately. The final preview shows the exact first run.', '/every {when} {brief}', { fields: [textField('when', 'When', 'hour, night, week, day 06:30, or monday 09:00', { initial: 'day 09:00' }), brief] }),
    operation('Remove schedule', 'Stop this recurring line for this repo. Already running work continues.', '/every off {schedule}', { fields: [pickField('schedule', 'Schedule', 'schedule')] }),
  ] },
  { name: '/failures', title: 'Work that stopped', operations: [readOperation('Read failures', '/failures'), readOperation('By day', '/failures days'), readOperation('By task size', '/failures sizes')] },
  { name: '/review', title: 'Reviews', onTask: 0, operations: [targetOperation('/review', 'Read saved review', 'Read the existing review without buying a fresh one.', { handoff: 'review' }), operation('Run fresh review', 'Spend usage on another review of this task.', '/review {task} again', { fields: [task], ...{ read: true } }), operation('Review pull request', 'Read this GitHub pull request using the configured reviewer.', '/review pr {pr}', { fields: [textField('pr', 'Pull request number', 'The GitHub pull request number.', { token: true })], ...{ read: true } }), operation('Setting: review finished tasks', 'A setting for every project: whether a second model checks each finished task.', '/review {mode}', { fields: [textField('mode', 'Review finished tasks', 'on or off', { choices: choices('on', 'off') })] })] },
  { name: '/dismiss', title: 'Overrule a review finding', operations: [operation('Overrule finding', 'This finding will stop blocking the task. The reason is kept as feedback for future reviews.', '/dismiss {task} {finding} {reason}', { fields: [task, pickField('finding', 'Finding', 'finding'), reasonField] })] },
  { name: '/pin', title: 'Pin a worker model', status: '/pin', operations: [
    operation('Pin this repository', 'Use this worker for the repo. An explicit worker-role choice still takes precedence.', '/pin repo {model}', { fields: [pickField('model', 'Worker model', 'model')] }),
    operation('Pin a task', 'Use this worker for one selected task, ahead of repo and role choices.', '/pin {task} {model}', { fields: [task, pickField('model', 'Worker model', 'model')] }),
    operation('Clear repository pin', 'Use the normal worker-role choice for this repository.', '/pin repo'),
    operation('Clear task pin', 'Use the normal repo and role choices for the selected task.', '/pin {task}', { fields: [task] }),
  ] },

];
