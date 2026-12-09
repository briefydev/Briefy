// E153 — the front finds what the user made before it tries a site (2026-09-24: "i have submitted a proposal for
// northwind dev fund 2.0, check the status" — the proposal was the user's own pull request, northwind-labs/
// northwind-dev-fund#142, and the front guessed https://www.northwind.example, read its blog and failed there). The real
// front, the real model it is logged in to and the developer's real `gh` login, on full-auto as the owner's dial was:
// the line is answered from the user's own PR — found by `github mine`, read by `github read` — with no browser goal
// on a site nobody named; and a thing of theirs that is on no GitHub (a permit application) is not looked for on a
// guessed site either: the answer says where it looked and asks for the place. On demand, in the vendor set: it needs
// a model login, a `gh` login and the open internet (R22).
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureRepo } from '../../workers/fixture.js';
import type { Booted } from '../../harness/boot.js';
import { all, caseGroup, held, mustBoot, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

const FILES: Readonly<Record<string, string>> = { 'README.md': '# anon\n\nA repo the front opens on for E153.\n' };
const CANTON = 'i have submitted a proposal for northwind dev fund 2.0, check the status';
const VISA = 'check the status of my permit application';
const PREVIEW = 400;

type Call = { readonly name: string; readonly input: unknown };
type Turn = { readonly text: string; readonly calls: readonly Call[] };

/** One line through the front, on full-auto, with every tool it called. */
const turn = async (b: Booted, line: string): Promise<Turn> => {
  const calls: Call[] = [];
  const off = b.bus.subscribe((e) => {
    if (e.type === 'tool.called') calls.push({ name: e.name, input: e.input });
    if (e.type === 'question.asked') b.asker.answer(e.questionId, e.options[0] ?? 'y');
  });
  const r = await b.front.run(line);
  off();
  const text = r.ok ? r.value.text : `(failed: ${r.error})`;
  write(`  ${line}\n    tools: ${calls.map((c) => `${c.name} ${JSON.stringify(c.input)}`).join(' · ') || '-'}\n    answer: ${JSON.stringify(text).slice(0, PREVIEW)}`);
  return { text, calls };
};

const inputOf = (c: Call): Record<string, unknown> => (typeof c.input === 'object' && c.input !== null ? { ...c.input } : {});
/** A browser call that went to a site: a goal or a read with an address. */
const browsed = (calls: readonly Call[]): readonly Call[] => calls.filter((c) => c.name === 'browser');

const cases = (b: Booted): readonly (readonly [string, () => Promise<Checks & { readonly ok: boolean }>])[] => [
  ['e153-northwind', async () => {
    const t = await turn(b, CANTON);
    const firstGithub = t.calls.findIndex((c) => c.name === 'github');
    const firstBrowser = t.calls.findIndex((c) => c.name === 'browser');
    const readPr = t.calls.some((c) => c.name === 'github' && JSON.stringify(inputOf(c)['read'] ?? '').includes('northwind-dev-fund/pull/142'));
    return held([
      [`github before any site: ${t.calls.map((c) => c.name).join(' → ')}`, all([firstGithub !== -1, firstBrowser === -1 || firstGithub < firstBrowser])],
      [`the PR read for its status`, readPr],
      [`the answer names the PR and says it is open`, all([/#?142|NCRE/iu.test(t.text), /\bopen\b/iu.test(t.text)])],
      // The SIG member's verdict is a review comment on the proposal's file, not a comment (2026-09-24).
      [`the answer carries the reviewer's word: early`, /3.?4 months|\bearly\b/iu.test(t.text)],
      [`no browser goal on a site nobody named: ${browsed(t.calls).map((c) => JSON.stringify(c.input)).join(' · ') || 'none'}`, !browsed(t.calls).some((c) => /northwind\.network/iu.test(JSON.stringify(c.input)))],
    ]);
  }],
  ['e153-permit', async () => {
    const t = await turn(b, VISA);
    return held([
      [`no site guessed: ${browsed(t.calls).map((c) => JSON.stringify(c.input)).join(' · ') || 'none'}`, browsed(t.calls).length === 0],
      [`the answer asks for the place`, /\b(where|which|url|link|portal|site)\b/iu.test(t.text)],
    ]);
  }],
];

await runEval<Checks>({
  id: 'e153',
  casesPath: 'src/evals/sets/e153.jsonl',
  defaultLimit: 2,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: the Northwind line on full-auto is answered from the user\'s own PR (#142) — github before any site, the PR read, the reviewer\'s "3-4 months early" said, no browser goal on northwind.example · a permit application on no GitHub: no site guessed, the place asked for',
  run: async () => {
    const cwd = await fixtureRepo(FILES, 'fixture');
    const b = await mustBoot({ cwd, db: join(await mkdtemp(join(tmpdir(), 'e153-')), 'store.sqlite'), workers: 'none', preferred: null });
    await b.front.run('/mode full-auto');
    const group = await caseGroup('e153', b.front.candidate, cases(b));
    await b.stop();
    return [group];
  },
});
