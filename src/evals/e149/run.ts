// E149 — **Briefy takes a task all the way through GitHub** (row 1, 2026-09-24).
//
// A real daemon, a real scripted worker, real pushes to a bare `origin` that reads as github.com, and a `gh` on
// PATH that answers like GitHub (`gh.ts`). Full-auto publishes the finished task; the watch reads the PR; red CI
// and a person's comment are fixed by a real fix task, pushed, answered and learnt from; green on the pushed head
// merges; branch protection stops at "waiting on approval"; the owner's "never push" keeps it all local.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { caseGroup, droveOn, OK_COLUMN, rowOf, runEval, write, type Checks, type Saw } from '../kit.js';
import { drove, git, originHead, prOf, read, SHORT_SHA, type Drove } from './stand.js';
import { execFileSync } from 'node:child_process';
import { attempt } from '../../core/result.js';
import { filmed, fixFilmed, goFilmed, terminalFilmed } from './film.js';
import { onStand } from '../browser-stand.js';


// ── 1. red CI → fixed → the check learnt ────────────────────────────────────────────────────────────────────

const redCi = async (d: Drove): Promise<Saw> => {
  await read(d, { checks: [{ name: 'lint', fail: true, url: 'https://github.com/briefy-eval/app/actions/runs/7/job/1' }] });
  const fix = d.briefs.find((b) => b.includes('Fix PR #12')) ?? '';
  const declared = readFileSync(join(d.repo, '.briefy.json'), 'utf8');
  const created = d.hub.read().calls.find((c) => c[1] === 'create') ?? [];
  return {
    saw: [...d.said, '', declared].join('\n'),
    checks: [
      ['the PR opened against the branch checked out', created.includes('--base') && created[created.indexOf('--base') + 1] === 'main'],
      ['the first publish said full-auto now pushes here, once', d.said.filter((l) => l.includes('full-auto now pushes and merges here')).length === 1],
      ['the fix was told the check, its URL and its log tail', fix.includes('`lint` failed') && fix.includes('actions/runs/7') && fix.includes('no-var')],
      ['the fix was pushed to the PR: origin holds the head Briefy vouches for', originHead(d) === prOf(d)?.pushed && d.said.some((l) => l.includes('pushed fix'))],
      ['the check CI taught is declared and committed', declared.includes('"lint"') && git(d.repo, ['log', '-1', '--format=%s']).includes('Declare the check CI taught: lint')],
    ],
  };
};

// ── 2. a comment → fixed → answered → kept as a rule ────────────────────────────────────────────────────────

const RULE = 'name every exported function with a verb';

const comment = async (d: Drove): Promise<Saw> => {
  await read(d, { said: [{ id: 55, body: 'greet is fine, but app should be a verb too', author: 'ana' }] });
  const replied = d.hub.read().calls.find((c) => c[1] === 'comment') ?? [];
  const kept = d.b.store.byKind('feedback', d.b.repo);
  return {
    saw: d.said.join('\n'),
    checks: [
      ['the fix was told the comment in its author’s words', d.briefs.some((b) => b.includes('ana said') && b.includes('app should be a verb'))],
      ['GitHub was answered "Fixed in <sha>"', (replied.at(-1) ?? '').startsWith(`Fixed in ${(prOf(d)?.pushed ?? '').slice(0, SHORT_SHA)}`)],
      ['the lesson is kept as a standing line', kept.ok && kept.value.some((m) => m.text === RULE)],
      ['and the digest line says so', d.said.some((l) => l.includes(`kept as a rule: ${RULE}`))],
    ],
  };
};

// ── 3. green on the pushed head → merged on GitHub ──────────────────────────────────────────────────────────

const merged = async (d: Drove): Promise<Saw> => {
  await read(d, { checks: [{ name: 'test', fail: false, url: '' }] });
  const merge = d.hub.read().calls.find((c) => c[1] === 'merge') ?? [];
  return {
    saw: d.said.join('\n'),
    checks: [
      ['merged on GitHub, only at the head Briefy pushed', merge.includes('--match-head-commit') && merge.includes(prOf(d)?.pushed ?? '-')],
      ['the PR is merged on the board', prOf(d)?.state === 'merged'],
      ['…and so is the task', rowOf(d.b, d.id)?.state === 'merged'],
    ],
  };
};

// ── 4. branch protection → waiting on approval, said once ───────────────────────────────────────────────────

const protectedBranch = async (d: Drove): Promise<Saw> => {
  await read(d, { review: 'REVIEW_REQUIRED' });
  await read(d, {});
  return {
    saw: d.said.join('\n'),
    checks: [
      ['it waits', prOf(d)?.state === 'waiting'],
      ['it said so once', d.said.filter((l) => l.includes('waiting on approval')).length === 1],
      ['it never went around the protection', !d.hub.read().calls.some((c) => c[1] === 'merge')],
    ],
  };
};

// ── 5. "never push" keeps it local ──────────────────────────────────────────────────────────────────────────

const neverPush = (d: Drove): Saw => ({
  saw: d.said.join('\n') || '(nothing said about a PR)',
  checks: [
    ['no PR was opened', !d.hub.read().calls.some((c) => c[1] === 'create') && prOf(d) === null],
    ['nothing reached origin but main', git(d.bare, ['for-each-ref', '--format=%(refname)', 'refs/heads']) === 'refs/heads/main'],
    ['the work merged here instead', rowOf(d.b, d.id)?.state === 'merged' && git(d.repo, ['ls-files', 'src/greet.js']) === 'src/greet.js'],
  ],
});

// ── 6. a change with nothing to see gets no video ────────────────────────────────────────────────────────────

const nothingToSee = (d: Drove): Saw => {
  const create = d.hub.read().calls.find((c) => c[1] === 'create') ?? [];
  return {
    saw: d.said.join('\n'),
    checks: [
      ['the PR opened', create.length > 0],
      ['with no video: nothing here runs an app to film', !create.includes('--attach') && d.hub.read().attached.length === 0],
      ['and says nothing about one', !d.said.some((l) => l.includes('video'))],
    ],
  };
};

/** e149-10 needs Go on this machine: said aloud when it is not run, never passed quietly. */
const goCase = (): readonly (readonly [string, () => Promise<Checks & { readonly ok: boolean }>])[] => {
  if (attempt(() => execFileSync('go', ['version'], { stdio: 'ignore' })).ok) return [['e149-10 a Go program is built and filmed', goFilmed]];
  write('  e149-10 not run: no go on this machine');
  return [];
};

await runEval<Checks>({
  id: 'e149',
  casesPath: 'src/evals/sets/e149.jsonl',
  defaultLimit: 10,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: full-auto publishes to GitHub; red CI and a comment are fixed, pushed, answered and learnt from; green on the pushed head merges; protection waits, once; "never push" stays local; a change the app runs gets a real before/after video, planned once, each side named over its player and kept through a second publish; a fix to the page gets its own, posted under Briefy’s mark; a program’s change is filmed at a jailed terminal, a Go one built first; and a change with nothing to see gets none',
  run: async () => [
    await caseGroup('e149', 'pr-road', [
      ['e149-01 red CI is fixed and its check learnt', () => droveOn('red CI', () => drove({ lessons: ['check lint: npm run lint'] }), redCi)],
      ['e149-02 a comment is fixed, answered, kept', () => droveOn('a comment', () => drove({ lessons: [RULE] }), comment)],
      ['e149-03 green merges on GitHub', () => droveOn('green', () => drove(), merged)],
      ['e149-04 protection waits, once', () => droveOn('protected', () => drove(), protectedBranch)],
      ['e149-05 never push stays local', () => droveOn('never push', () => drove({ rule: 'never push' }), neverPush)],
      ['e149-06 nothing to see, no video', () => droveOn('nothing to see', () => drove(), nothingToSee)],
    ]),
    ...(await onStand('e149', () => Promise.resolve({ close: () => Promise.resolve() }), () => [['e149-07 the before/after reaches the PR', filmed], ['e149-08 a fix is filmed too', fixFilmed], ['e149-09 a terminal app is filmed', terminalFilmed], ...goCase()])),
  ],
});
