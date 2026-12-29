// A browser goal in the panel: its site, its time and its steps as plain lines while it runs, and one line that opens them
// once it is over. All it shows is what the daemon said of the goal, set as text; the clock alone runs on by itself.
import type { Job } from '../src/core/job.js';
import { isRecord, made, must } from './page.js';

/** How many of the last steps show; the rest are behind a press. */
const LAST = 5;
const MS_PER_S = 1000, S_PER_MIN = 60;

const isStep = (v: unknown): v is Job['steps'][number] => isRecord(v) && ['id', 'state', 'did', 'what'].every((k) => typeof v[k] === 'string');
const nowIn = (v: unknown): Pick<Job, 'now'> => (isRecord(v) && typeof v['text'] === 'string' ? { now: { text: v['text'], ...(v['user'] === true ? { user: true } : {}) } } : {});
const END: ReadonlySet<unknown> = new Set(['done', 'not done', 'stopped']);
const isEnd = (v: unknown): v is NonNullable<Job['end']> => END.has(v);

/** What the daemon said of a goal, or nothing where it is not one this panel can read. */
export const jobIn = (p: unknown): { readonly job?: Job } => {
  if (!isRecord(p) || typeof p['site'] !== 'string' || typeof p['ms'] !== 'number' || !Array.isArray(p['steps'])) return {};
  const sites = Array.isArray(p['sites']) ? p['sites'].filter((s) => typeof s === 'string') : [];
  return { job: { site: p['site'], sites: sites.length === 0 ? [p['site']] : sites, ms: p['ms'], steps: p['steps'].filter(isStep), ...(typeof p['tab'] === 'number' ? { tab: p['tab'] } : {}), ...(typeof p['earlier'] === 'number' ? { earlier: p['earlier'] } : {}), ...nowIn(p['now']), ...(isEnd(p['end']) ? { end: p['end'] } : {}) } };
};

/** A number and its unit stay on one line. */
const of = (n: number, unit: string): string => `${String(n)}\u00a0${unit}`;
const lasted = (ms: number): string => {
  const s = Math.floor(ms / MS_PER_S), min = Math.floor(s / S_PER_MIN);
  return min === 0 ? of(s, 's') : `${of(min, 'min')} ${of(s % S_PER_MIN, 's')}`;
};
/** The time since a moment, which runs on by itself; it stands still from null on, and once it has left the page. */
export const clockOf = (): { readonly node: HTMLElement; readonly from: (began: number | null) => void } => {
  const node = made('span', 'clock');
  let began: number | null = null, ticking: ReturnType<typeof setInterval> | null = null;
  const stops = (): void => {
    if (ticking !== null) clearInterval(ticking);
    ticking = null;
  };
  const draw = (): void => { if (began !== null) node.textContent = lasted(Math.max(0, Date.now() - began)); };
  const tick = (): void => {
    if (node.isConnected) draw();
    else stops();
  };
  return {
    node,
    from: (at) => {
      began = at;
      draw();
      if (at === null) stops();
      else ticking ??= setInterval(tick, MS_PER_S);
    },
  };
};
const plural = (n: number, what: string): string => `${String(n)} ${what}${n === 1 ? '' : 's'}`;

const sitesSaid = ({ site, sites: [first = site, ...more] }: Job): string => (more.length === 0 ? first : more.length === 1 ? `${first} and ${more[0] ?? ''}` : `${first} and ${String(more.length)} more`);
/** Its end as the daemon said it. A goal its turn ended on never said one, and is told by its steps alone. */
const endSaid = (job: Job): string => {
  const on = sitesSaid(job), steps = plural(job.steps.length + (job.earlier ?? 0), 'step'), time = lasted(job.ms);
  if (job.end === 'not done') return `Did not finish on ${on}: ${steps}, ${time}`;
  return job.end === 'stopped' ? `Stopped on ${on}: ${steps}, ${time}` : `${steps} on ${on}, ${time}`;
};

export const rowOf = (state: string, o: { readonly did: string; readonly what?: string; readonly note?: string | undefined }): HTMLElement => {
  const row = made('li', 'step'), said = made('div', 'did');
  row.dataset['state'] = state;
  said.append(made('span', 'words', `${o.did} ${o.what ?? ''}`.trim()), ...(o.note === undefined ? [] : [made('div', 'note', o.note)]));
  row.append(said);
  return row;
};
/** One line at most is under way: what the goal is at between its steps, or the last of the steps that went out together. */
const rowsOf = (job: Job, { open }: { readonly open: boolean }): readonly HTMLElement[] => {
  const last = job.steps.at(-1), live = open && job.end === undefined;
  const rows = job.steps.map((s) => rowOf(s.state !== 'running' ? s.state : live && job.now === undefined && s === last ? 'running' : 'left', s));
  return job.now === undefined || !live ? rows : [...rows, rowOf(job.now.user === true ? 'user' : 'running', { did: job.now.text })];
};

/** Whether the tab is one of Briefy's in this browser; with `show`, it is brought in front as well. */
const askTab = async (tabId: number, o: { readonly show?: true } = {}): Promise<boolean> => (await chrome.runtime.sendMessage({ type: 'briefys-tab', tabId, ...o }).catch(() => false)) === true;

type Shown = { readonly job: Job; /** When the panel heard it. */ readonly at: number; /** Its turn goes on. */ readonly open: boolean };
export type JobBox = { readonly box: HTMLElement; readonly draw: (shown: Shown) => void };

export const jobBox = (): JobBox => {
  const box = made('div', 'job'), head = made('div', 'jobhead'), site = made('b'), clock = clockOf(), show = made('button', 'show', 'Show tab');
  const more = made('button', 'earlier'), list = made('ol'), heard = must('heard');
  const fold = made('details'), summary = made('summary'), whole = made('ol');
  let shown: Shown | null = null, all = false, told = '', tab: number | undefined;
  show.type = 'button';
  more.type = 'button';
  show.hidden = true;
  head.append(site, ' ', clock.node, ' ', show);
  fold.append(summary, whole);

  /** Offered only where this browser holds the tab as one of Briefy's. */
  const offer = (tabId: number | undefined): void => {
    if (tabId === tab) return;
    tab = tabId;
    show.hidden = true;
    if (tabId !== undefined) void askTab(tabId).then((yes) => { if (tab === tabId) show.hidden = !yes; });
  };
  show.addEventListener('click', () => {
    if (tab !== undefined) void askTab(tab, { show: true }).then((yes) => { show.hidden = !yes; });
  });

  const drawList = ({ job, open }: Shown): void => {
    const rows = rowsOf(job, { open }), steps = job.steps.length, hidden = Math.max(0, steps - LAST), gone = job.earlier ?? 0;
    more.hidden = hidden === 0;
    more.ariaExpanded = String(all);
    more.textContent = all ? 'Fewer steps' : plural(hidden + gone, 'earlier step');
    const cut = all && gone > 0 ? [rowOf('left', { did: `The first ${String(gone)} are not listed` })] : [];
    list.replaceChildren(...cut, ...(all ? rows : rows.slice(hidden)));
  };
  more.addEventListener('click', () => {
    all = !all;
    if (shown !== null) drawList(shown);
  });
  const running = (now: Shown): void => {
    if (!box.classList.contains('running')) box.replaceChildren(head, more, list);
    site.textContent = now.job.site;
    clock.from(now.at - now.job.ms);
    offer(now.job.tab);
    drawList(now);
    const current = list.querySelector('[data-state="running"], [data-state="user"]')?.textContent ?? '';
    if (current !== '' && current !== told) heard.textContent = current;
    told = current;
  };
  const over = ({ job }: Shown): void => {
    const gone = job.earlier ?? 0;
    summary.textContent = endSaid(job);
    fold.dataset['end'] = job.end ?? '';
    whole.replaceChildren(...(gone === 0 ? [] : [rowOf('left', { did: `The first ${String(gone)} are not listed` })]), ...rowsOf(job, { open: false }));
    if (!box.contains(fold)) box.replaceChildren(fold);
  };
  return {
    box,
    draw: (now) => {
      shown = now;
      const live = now.open && now.job.end === undefined;
      if (live) running(now);
      else over(now);
      box.classList.toggle('running', live);
      if (!live) clock.from(null);
    },
  };
};
