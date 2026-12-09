// E102 — the workflow that induces itself (T9; D14): the same login done on two sites whose documents share
// nothing — one planner turn each — is learned by the curator as a workflow memory the moment the second flow
// is kept: the acts the two share, what each site called its fields and its button as find slots, the words
// the goal spells as the text to type. On a third site the planner is offered it as text before the page,
// and the third login is done on that one turn — no re-plan — with the third site's names folded into the
// slots after. Without the offer the same planner has nothing to plan from, and the goal is not done: the
// third site's login is the workflow's. Gated on the real extension in a throwaway Chrome against three
// fixture sites the eval serves; the planner and the validator are scripts, the daemon's part real.
import { join } from 'node:path';
import { FROM_GOAL, workflowsOn } from '../../browser/workflows.js';
import { createBus } from '../../core/events.js';
import { ok, type Result } from '../../core/result.js';
import { flowsOn } from '../../drive/flows.js';
import { wordsIn } from '../../drive/heal.js';
import type { Workflows } from '../../drive/keep.js';
import { createCurator } from '../../memory/curator.js';
import { workflowGoal } from '../../memory/kinds.js';
import { goalKey } from '../../memory/store-flows.js';
import { openStore, type Store } from '../../memory/store.js';
import { goalRig, onStand, type Rig, type Script, type Stand } from '../browser-stand.js';
import { all, asOutcome, held, OK_COLUMN, refIn, runEval, type Checks } from '../kit.js';
import { PASSWORD, serveSites, USER, WELCOME, type Sites } from './pages.js';

const CASE_COUNT = 2;
const GOAL = `log in as ${USER} with the password ${PASSWORD}`;
const LINE_AT = /^(\S+) "([^"]*)" \[(e\d+)\]/u;
const ONE_TURN = 1;

type Case = Checks & { readonly ok: boolean };
/** What every case stands on: the three sites, the store on disk, its curator, the workflows on them, and the
 *  kind of every memory the curator wrote. */
type F = Sites & { readonly store: Store; readonly written: string[]; readonly workflows: Workflows };

const serve = async (): Promise<F> => {
  const sites = await serveSites();
  const opened = openStore(join(process.env['TMPDIR'] ?? '/tmp', `e102-${String(process.pid)}.sqlite`));
  if (!opened.ok) throw new Error(opened.error.message);
  const bus = createBus();
  const written: string[] = [];
  bus.subscribe((e) => { if (e.type === 'memory.written') written.push(e.kind); });
  const curator = createCurator(opened.value, bus);
  return { ...sites, store: opened.value, written, workflows: workflowsOn({ store: opened.value, curator }), close: async () => { opened.value.close(); await sites.close(); } };
};

/** The validator by script: the welcome on the page, or not. */
const judge = (prompt: string): Result<string, string> => ok(prompt.includes(`Words:\n${WELCOME}`) ? '{"pass": true, "reason": "the page says welcome"}' : '{"pass": false, "reason": "no welcome on the page"}');

/** The goals on the store's flows and its workflows — or, for the control, on no workflows at all. */
const rig = (s: Stand, f: F, plan: Script, o: { readonly offered: boolean } = { offered: true }): Rig => goalRig(s, { plan, judge, flows: flowsOn(f.store), workflows: o.offered ? f.workflows : null });

/** A site's own login, by the refs its tree lists: what a planner reading that page writes. */
const loginOn = (user: string, press: string): Script => (p) => ({
  steps: [
    { step: 'type', ref: refIn(p, new RegExp(`textbox "${user}" \\[(e\\d+)\\]`, 'u')), text: USER },
    { step: 'type', ref: refIn(p, /textbox "Password" \[(e\d+)\]/u), text: PASSWORD },
    { step: 'click', ref: refIn(p, new RegExp(`button "${press}" \\[(e\\d+)\\]`, 'u')) },
    { step: 'wait', signal: 'route' },
    { step: 'expect', fact: 'text', value: WELCOME },
  ],
});

const isSlot = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const WORKFLOW_AT = /^- workflow “[^”]+” — browser, learned on \d+ sites \([^)]*\): (\[.*\])$/mu;
const TREE_AT = /\nTree:\n([\s\S]*?)\n\nWords:/u;

/** The ref on this page for a find slot: the line of the slot's role whose name is one the slot lists, else
 *  one that shares a word with one of them — how a planner reads "a | b" against a page it has never seen. */
const refFor = (tree: readonly string[], slot: Record<string, unknown>): string | null => {
  const names = String(slot['find']).split(' | ').map((n) => n.toLowerCase());
  const lines = tree.flatMap((l) => { const m = LINE_AT.exec(l); return m === null ? [] : [{ role: m[1] ?? '', name: (m[2] ?? '').toLowerCase(), ref: m[3] ?? '' }]; }).filter((l) => slot['role'] === undefined || l.role === slot['role']);
  const exact = lines.find((l) => names.includes(l.name));
  const alike = lines.find((l) => wordsIn(l.name).some((w) => names.some((n) => wordsIn(n).includes(w))));
  return (exact ?? alike)?.ref ?? null;
};

/** The planner on the third site: it knows nothing of the page and plans only from a workflow offered to it —
 *  each find slot resolved to a ref on the tree, the rest as the slot says; with no offer, no plan. */
const fromWorkflow: Script = (p) => {
  const offered = WORKFLOW_AT.exec(p)?.[1];
  const tree = (TREE_AT.exec(p)?.[1] ?? '').split('\n');
  if (offered === undefined) return { steps: [], note: 'no workflow offered, and this page is new to me' };
  const slots: unknown = JSON.parse(offered);
  const steps = (Array.isArray(slots) ? slots : []).flatMap((slot: unknown): unknown[] => {
    if (!isSlot(slot)) return [];
    const { find: dropped, role, ...rest } = slot;
    if (dropped === undefined) return [rest];
    const ref = refFor(tree, { find: dropped, role });
    return ref === null || rest['text'] === FROM_GOAL ? [] : [{ ...rest, ref }];
  });
  return { steps, note: 'from the workflow' };
};

/** The one workflow row, or null. */
const learned = (f: F): { readonly text: string; readonly provenance: string } | null => {
  const rows = f.store.byKind('workflow');
  const row = rows.ok ? rows.value.find((m) => goalKey(workflowGoal(m.text) ?? '') === goalKey(GOAL)) : undefined;
  return row === undefined ? null : { text: row.text, provenance: row.provenance };
};

/** The first site logs in on one planner turn and nothing is learned; the second site's login, on its own
 *  turn, makes the workflow: the curator's memory, the slots what the two sites called things. */
const twoSites = async (s: Stand, f: F): Promise<Case> => {
  const a = rig(s, f, loginOn('Email', 'Sign in'));
  const first = asOutcome(await a.goals.do(GOAL, `${f.a.origin}/`));
  const none = learned(f);
  const b = rig(s, f, loginOn('Username', 'Log in'));
  const second = asOutcome(await b.goals.do(GOAL, `${f.b.origin}/`));
  const w = learned(f);
  const written = f.written.filter((k) => k === 'workflow');
  const hosts = [f.a.origin, f.b.origin].map((o) => new URL(o).host).join(', ');
  return held([
    [`the first site, one planner turn, nothing to learn yet: ${first.line}`, all([first.done, a.planned.length === ONE_TURN, none === null, !a.logged.some((l) => l.includes('workflow'))])],
    [`the second site, one planner turn, the workflow learned: ${b.logged.at(-1) ?? ''}`, all([second.done, b.planned.length === ONE_TURN, b.logged.at(-1) === `browser: a workflow for “${GOAL}” is learned — 5 steps, 3 find slots, from 2 sites`])],
    [`the curator wrote it (${String(written.length)} memory.written of kind workflow, provenance ${w?.provenance ?? '—'})`, all([written.length === 1, w?.provenance === 'curator'])],
    [`the slots are what the two sites called things: ${w?.text.slice(w.text.indexOf(': [')) ?? 'no workflow'}`, w?.text === `workflow “${GOAL}” — browser, learned on 2 sites (${hosts}): [{"step":"type","role":"textbox","find":"Email | Username","text":"${USER}"},{"step":"type","role":"textbox","find":"Password","text":"${PASSWORD}"},{"step":"click","role":"button","find":"Sign in | Log in"},{"step":"wait","signal":"route"},{"step":"expect","fact":"text","value":"${WELCOME}"}]`],
  ]);
};

const treeIn = (prompt: string): string => TREE_AT.exec(prompt)?.[1] ?? '';

/** The third site — a document neither of the first two had — logs in on the workflow's plan: one planner turn,
 *  no re-plan, the offer in the prompt before the page; the same planner with no offer has nothing to plan
 *  from. The third site's names fold into the slots after. */
const thirdSite = async (s: Stand, f: F): Promise<Case> => {
  const blind = rig(s, f, fromWorkflow, { offered: false });
  const without = asOutcome(await blind.goals.do(GOAL, `${f.c.origin}/`));
  const c = rig(s, f, fromWorkflow);
  const done = asOutcome(await c.goals.do(GOAL, `${f.c.origin}/`));
  const prompt = c.planned[0] ?? '';
  const trees = [f.a.origin, f.b.origin].map((o) => f.store.flowOf('browser', o, goalKey(GOAL)));
  const tree = treeIn(prompt);
  const w = learned(f);
  const flow = f.store.flowOf('browser', f.c.origin, goalKey(GOAL));
  // The plan's own acts: the one quiet wait Briefy makes before the validator reads a page it moved to is not one.
  const ran = c.calls.flatMap((x) => (x.type === 'run' && !(x.steps.length === 1 && x.steps[0]?.step === 'wait' && x.steps[0].signal === 'quiet') ? x.steps.map((st) => st.step) : []));
  return held([
    [`with no workflow offered the same planner has no plan, and nothing is kept: ${without.line} — ${blind.logged.find((l) => l.includes('the planner notes')) ?? ''}`, all([!without.done, without.line.includes('no welcome on the page'), blind.planned.length === ONE_TURN, !(blind.planned[0] ?? '').includes('Done elsewhere'), !blind.calls.some((x) => x.type === 'run'), blind.logged.some((l) => l === 'browser: the planner notes — no workflow offered, and this page is new to me')])],
    [`offered, the third site is done on one planner turn, no re-plan: ${done.line}`, all([done.done, c.planned.length === ONE_TURN, done.cost.turns === ONE_TURN, done.findings.every((x) => x.ok)])],
    [`the offer stood in the prompt as text, before the page`, all([prompt.indexOf('Done elsewhere — workflows that reached this goal on other sites') < prompt.indexOf('\nPage: '), prompt.includes(`- workflow “${GOAL}” — browser, learned on 2 sites`)])],
    [`the third document is its own: ${tree.split('\n').filter((l) => l.startsWith('textbox') || l.startsWith('button') || l.startsWith('checkbox')).join(' · ')}`, all([tree.includes('textbox "Email address"'), tree.includes('checkbox "Remember me"'), tree.indexOf('button "Sign up"') < tree.indexOf('button "Sign in"'), trees.every((t) => t.ok && t.value !== null)])],
    [`the plan ran the workflow's acts by this page's refs: ${ran.join(' ')}`, ran.join(' ') === 'type type click wait expect'],
    [`the third site's flow is kept and the workflow renewed with its names: ${c.logged.at(-1) ?? ''}`, all([flow.ok && flow.value !== null, c.logged.at(-1) === `browser: the workflow for “${GOAL}” is renewed — 3 sites now`, w?.text.includes('"find":"Email | Username | Email address"') === true, w?.text.includes('learned on 3 sites') === true])],
  ]);
};

await runEval<Checks>({
  id: 'e102',
  casesPath: 'src/evals/sets/e102.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: two fixture sites with different DOMs and the same login shape → the third site completes login with the workflow\'s plan and 0 re-plans',
  run: () =>
    onStand('e102', serve, (s, _chrome, f) => [
      ['e102-two-sites', () => twoSites(s, f)],
      ['e102-third-site', () => thirdSite(s, f)],
    ]),
});
