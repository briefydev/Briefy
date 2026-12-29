// A turn's steps over its reply, in the order they came: a line each while the turn runs, and one line that says how many
// once it is over, which opens them again. A browser goal stands by itself among them (`panel-job.ts`). The words are
// the daemon's, set as text.
import type { Job } from '../src/core/job.js';
import { made } from './page.js';
import { jobBox, rowOf } from './panel-job.js';

export type Step = { readonly callId: string; readonly state: string; readonly text: string; /** How far a long one is. */ readonly now?: string; /** How its browser goal stands. */ readonly job?: Job; /** When that was heard. */ readonly at?: number };
/** `now`: what the turn is at between its steps; it is no step and leaves no line. `worded`: its reply has words. */
type Course = { readonly steps: readonly Step[]; readonly now: string; readonly open: boolean; readonly worded: boolean };
export type Steps = { readonly box: HTMLElement; readonly draw: (course: Course) => void };

/** What stands where nothing else says that the turn goes on. */
const AT_WORK = 'Working on it';

type Group = { readonly key: string; readonly list: boolean; readonly steps: Step[]; now: string };
/** What the turn is at where no step of it runs, or nothing. */
const between = ({ steps, now, open, worded }: Course): string => {
  if (!open) return '';
  return now !== '' || worded || steps.some((s) => s.state === 'running') ? now : AT_WORK;
};
/** The steps as they are drawn: those beside each other in one list, and each browser goal by itself. */
const groupsOf = (course: Course): readonly Group[] => {
  const groups: Group[] = [], at = between(course);
  for (const s of course.steps) {
    const last = groups.at(-1);
    if (s.job === undefined && last?.list === true) last.steps.push(s);
    else groups.push({ key: `${s.job === undefined ? 'list' : 'goal'} ${s.callId}`, list: s.job === undefined, steps: [s], now: '' });
  }
  const last = groups.at(-1);
  if (at === '') return groups;
  if (last?.list === true) last.now = at;
  else groups.push({ key: 'list', list: true, steps: [], now: at });
  return groups;
};

type Part = { readonly node: HTMLElement; readonly draw: (group: Group, o: { readonly open: boolean }) => void };
const listPart = (): Part => {
  const box = made('details', 'steps'), count = made('summary'), list = made('ul');
  let running = false;
  box.append(count, list);
  return {
    node: box,
    draw: ({ steps, now }, { open }) => {
      // Folded as the turn ends, and from then on as the user left it.
      if (open !== running) box.open = open;
      running = open;
      box.classList.toggle('running', open);
      count.textContent = `${String(steps.length)} step${steps.length === 1 ? '' : 's'}`;
      // A call its turn ended on never said how it went, and no longer runs.
      const rows = steps.map((s) => rowOf(!open && s.state === 'running' ? 'left' : s.state, { did: open && s.now !== undefined && s.now !== '' ? `${s.text}, ${s.now}` : s.text }));
      list.replaceChildren(...rows, ...(now === '' ? [] : [rowOf('running', { did: now })]));
    },
  };
};
const goalPart = (): Part => {
  const { box, draw } = jobBox();
  // A call that is back leaves no goal running, whether or not its goal said how it ended.
  return { node: box, draw: ({ steps: [s] }, { open }) => { if (s?.job !== undefined) draw({ job: s.job, at: s.at ?? Date.now(), open: open && s.state === 'running' }); } };
};

export const stepsBox = (): Steps => {
  const box = made('div', 'course');
  const parts = new Map<string, Part>();
  let drawn = '';
  return {
    box,
    draw: (course) => {
      // A reply is drawn at each of its words; its steps only where they changed.
      const next = JSON.stringify(course);
      if (next === drawn) return;
      drawn = next;
      const groups = groupsOf(course), keys = new Set(groups.map((g) => g.key));
      for (const [key, { node }] of parts) if (!keys.has(key)) { node.remove(); parts.delete(key); }
      for (const [i, g] of groups.entries()) {
        const part = parts.get(g.key) ?? (g.list ? listPart() : goalPart());
        parts.set(g.key, part);
        // Moved only where it is not in its place, so the keyboard stays on what it is on.
        if (box.children[i] !== part.node) box.insertBefore(part.node, box.children[i] ?? null);
        part.draw(g, course);
      }
    },
  };
};
