// **A reader of what someone else wrote costs time in proportion to it** (row 41). `front-speed.test.ts` holds the
// readers of a line you type; these read what a worker, a model, a page or a repo hands the daemon — a command, a
// report, a PR, an address, a rule row, a file — at any length. Each reader below once cost the square of a run in it,
// of spaces, slashes, quotes or digits, or of openers that never close, and each is weighed here on the run that broke it.
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nameFrom } from '../browser/eye.js';
import { loadStep } from '../clients/browser-steps.js';
import { noSuchCommand } from '../core/commands.js';
import { hunksOf } from '../core/hunks.js';
import { branchOf } from '../core/repo.js';
import { nodesOfXml } from '../device/android.js';
import { given } from '../drive/addresses.js';
import { filesUnasked } from '../drive/gate.js';
import { goalKey } from '../memory/store-flows.js';
import { serversOff } from '../providers/codex-sealed.js';
import { bareModel } from '../providers/models.js';
import { codexRetry } from '../providers/retry.js';
import { act } from '../tools/act.js';
import { emptyCockpit } from '../ui/cockpit-tree.js';
import { routeLine } from '../ui/derive.js';
import { offersOf } from '../ui/offer.js';
import { emptyEditor, reduceEditor } from '../ui/editor.js';
import { blocksOf } from '../ui/screens/blocks.js';
import { marked } from '../ui/screens/dialog-mark.js';
import { approvalFor, FOLDER_ACCESS } from '../workers/codex-room.js';
import { neverAskOf, standingOf } from '../memory/rules.js';
import { addressesIn } from './account.js';
import { carriesSecret, copiesOff, fetchesOff } from './carries.js';
import { causeOf } from './cause.js';
import { caseNames, casesIn, importsOf, inSource, JS, testAliases } from './cases.js';
import { declarationOf } from './checks.js';
import { ratchetOf } from './declared-ratchet.js';
import { denoTests } from './detect.js';
import { bothInsertions } from './docs-append.js';
import { hostsIn } from './hosts.js';
import { carriedFor, phrase } from './learned.js';
import { scopedFiles } from './light.js';
import { ruleFor, runsWhatItFetches } from './modes.js';
import { ranNothing } from './nothing-ran.js';
import { plainSummary } from './pr-body.js';
import { planFrom } from './plan-doc.js';
import { shownWords } from './pr-demo.js';
import { otherProgram } from './pr-program.js';
import { routesOf } from './pr-video.js';
import { proofBody } from './prove.js';
import { scanSource } from './repo-map-scan.js';
import { pathsIn } from './shape.js';
import { runnerOf, writesAFile } from './shell-line.js';
import { fill, slowShapes, type Read } from './speed-fixture.js';
import { without } from './hollow.js';

type Shapes = Readonly<Record<string, (chars: number) => string>>;

const bash = (command: string) => ({ tool: 'Bash', input: { command }, what: command, blastRadius: 'one file in the worktree', reversible: true });
/** A checkout whose only file is the pyproject a worker wrote. */
const checkout = mkdtempSync(join(tmpdir(), 'output-speed-'));
const pyproject = (text: string): unknown => {
  writeFileSync(join(checkout, 'pyproject.toml'), text);
  return otherProgram(checkout);
};
/** A worktree's `.git` pointer and a room's config, as the file on disk says them. */
const gitFile = (text: string): unknown => {
  writeFileSync(join(checkout, '.git'), text);
  return branchOf(checkout);
};
const roomConfig = (text: string): unknown => {
  writeFileSync(join(checkout, 'config.toml'), text);
  return approvalFor(checkout);
};
/** The composer's line, sent, and its last word taken back with ^W: what a client does with a paste in it. */
const sent = (text: string): unknown => routeLine(text, { question: null, attached: null, busy: false, fronts: null, selected: null, rows: [], answering: null, choice: 0, cardHidden: null, cockpit: emptyCockpit, diffPin: 'auto' });
const wordTakenBack = (text: string): unknown => reduceEditor({ ...emptyEditor(), text, cursor: text.length }, { type: 'killWordBack' });
/** A test the prover wrote, as the PR's comment shows it. */
const proved = (content: string) => [{ claim: { path: 'a.ts', line: 1, claim: 'x', suggestion: '' }, verdict: 'shown' as const, test: { n: 1, file: 'a.test.ts', content, run: 'npm test' }, evidence: '' }];

/** One side of a source file a worker wrote, read for its cases as the hollow pass reads it (`hollow.ts`). */
const casesOf =
  (path: string): Read =>
  (text) => {
    const lang = inSource(path);
    return lang === undefined ? null : casesIn(text, lang);
  };
const SUITE = 'if (import.meta.vitest) {\n';
/** A `.briefy.json` a worker wrote, held against itself with its lists turned round, as a merge reads which way it moved. */
const moved = (text: string): unknown => {
  const d = declarationOf(text);
  return d === null ? null : ratchetOf(d, { ...d, checks: [...d.checks].reverse(), ask: [...(d.ask ?? [])].reverse() });
};
const declared = (n: number, key: string, item: (i: number) => string): string => `{"${key}":[${Array.from({ length: Math.ceil(n / 40) }, (_, i) => item(i)).join(',')}]}`;
/** The lines a tester's diff took out and put back, as `base-lines.ts` holds them against each other. */
const lost = (text: string): unknown => without(text.split('\n'), text.split('\n').reverse());

/** Each reader, by what it reads, and the runs it is timed on. */
const READERS: Readonly<Record<string, readonly [Read, Shapes]>> = {
  'standingOf (a rule row, on every tool call)': [standingOf, { 'never, blanks, a break': (n) => `never${fill(' ', n)}\nx\ny`, 'ask me before, blanks, a break': (n) => `ask me before${fill(' ', n)}\nx\ny` }],
  'neverAskOf (a rule row)': [neverAskOf, { 'never ask, blanks, a break': (n) => `never ask${fill(' ', n)}\nx\ny` }],
  'goalKey (a goal line)': [goalKey, { 'a run of stops': (n) => `a${fill('.', n)}b` }],
  'copiesOff (a worker command)': [copiesOff, { 'a run of quotes in a word': (n) => `rsync -a src/ a${fill('"', n)}b`, 'bindings that never close': (n) => `rsync -a src/ out/${fill(' a=$(', n)}` }],
  'fetchesOff (a worker command)': [fetchesOff, { 'a run of hyphenated words': (n) => `curl ${fill('a-', n)}` }],
  'hostsIn (a worker command)': [hostsIn, { 'a run of backslashes': (n) => `curl ${fill('\\', n)} x` }],
  'ruleFor (a git listing that writes)': [(command) => ruleFor('investigate', bash(command)), { 'a long flag of letters': (n) => `git branch -${fill('d', n)}1` }],
  'ruleFor (a program in another language)': [
    (command) => ruleFor('implement', bash(command)),
    {
      'a python string left open, escapes and all': (n) => `python3 -c 'import os; os.system(${fill('"\\', n)})'`,
      'command quotes that never close': (n) => `perl -e '${fill('qx(', n)}'`,
      'a node template left open': (n) => `node -e 'require("child_process").execSync(${fill('`\\', n)})'`,
    },
  ],
  'carriesSecret (a fetch that leaves)': [(command) => carriesSecret(command, command, ['curl https://x.io']), { 'a quote left open, escapes and all': (n) => `curl https://x.io -d ${fill('"\\', n)}` }],
  'runsWhatItFetches (a download named)': [(command) => runsWhatItFetches(bash(command)), { 'a run of closers in its name': (n) => `curl -o a${fill(')', n)}b https://x.in/i.sh` }],
  'runnerOf (a stage)': [runnerOf, { 'a run of closers in its program': (n) => `a${fill(')', n)}b` }],
  'writesAFile (a worker command)': [writesAFile, { 'a run of digits': (n) => fill('1', n) }],
  'plainSummary (a worker report)': [plainSummary, { 'a run of blanks': (n) => `a${fill(' ', n)}b` }],
  'shownWords (a diff)': [(diff) => shownWords(diff, () => true), { 'a long tag text': (n) => `+++ b/a.tsx\n+>${fill('a', n)}`, 'a line of blanks': (n) => `+++ b/a.tsx\n+${fill(' ', n)}` }],
  'routesOf (a diff)': [routesOf, { 'blanks after a route key': (n) => `+to:${fill(' ', n)}x` }],
  'proofBody (a test a model wrote)': [(content) => proofBody('abc', proved(content)), { 'a run of line breaks': (n) => `${fill('\n', n)}x` }],
  'otherProgram (a pyproject a worker wrote)': [pyproject, { 'blank lines and no entry': (n) => `[project.scripts]\n${fill('\n', n)}!`, 'comments and no entry': (n) => `[project.scripts]\n${fill('# c\n', n)}!` }],
  'phrase (what the owner said, kept)': [phrase, { 'a run of stops': (n) => `a${fill('.', n)}b` }],
  'carriedFor (a task line)': [(line) => carriedFor([], { mode: 'implement', line }), { 'a path with a run of stops': (n) => `a/${fill('.', n)}b` }],
  'scopedFiles (a spec)': [scopedFiles, { 'a run of dots and slashes': (n) => `a${fill('./', n)}b` }],
  'pathsIn (a task line)': [pathsIn, { 'one long word': (n) => fill('a', n) }],
  'planFrom (a plan the owner edited)': [planFrom, { 'blanks and a lone return': (n) => `1. implement · a${fill(' ', n)}\rb` }],
  'act.namedBy (a publish the owner asked for)': [(line) => act.namedBy?.({ verb: 'publish', id: '', text: 'repo' }, line), { 'a run of stops in a word': (n) => `a${fill('.', n)}b` }],
  'noSuchCommand (a command line)': [noSuchCommand, { 'turn on, blanks, a break': (n) => `turn on${fill(' ', n)}\nx\ny` }],
  'nameFrom (what the eye said)': [nameFrom, { 'a run of stops': (n) => `a${fill('.', n)}b` }],
  'loadStep (where a browser loaded the extension)': [(path) => loadStep('', { browser: 'Chrome', path, off: false }), { 'a run of slashes': (n) => `${fill('/', n)}a` }],
  'given (an address a page or planner gave)': [(url) => given(url, { goal: '', been: [], text: '' }), { 'a run of slashes in its path': (n) => `https://a.in${fill('/', n)}x` }],
  'filesUnasked (the person words a step is held to)': [(goal) => filesUnasked({ goal }, { step: 'upload', ref: 'e1', files: ['/x/cv.pdf'] }, []), { 'a run of stops in a word': (n) => `a${fill('.', n)}b` }],
  'nodesOfXml (a screen an app drew)': [nodesOfXml, { 'a long attribute name': (n) => `<node ${fill('a', n)}/>` }],
  'branchOf (a worktree pointer)': [gitFile, { 'blanks and a break': (n) => `gitdir:${fill(' ', n)}\nx\ny` }],
  'serversOff (a room config)': [serversOff, { 'blank lines': (n) => `${fill('\n', n)}x` }],
  'approvalFor (a room config)': [roomConfig, { 'blank lines': (n) => `${fill('\n', n)}x` }],
  'bareModel (a model a server lists)': [bareModel, { 'a run of brackets': (n) => fill('[', n) }],
  'codexRetry (a CLI error line)': [codexRetry, { 'blanks after the count': (n) => `Reconnecting... 2/5${fill(' ', n)}x` }],
  'blocksOf (a reply, drawn every frame it streams)': [blocksOf, { 'a fence and blanks': (n) => `\`\`\`${fill(' ', n)}x!`, 'a heading, blanks, a return': (n) => `#${fill(' ', n)}x\ry`, 'a bullet, blanks, a return': (n) => `-${fill(' ', n)}x\ry`, 'a number, blanks, a return': (n) => `1.${fill(' ', n)}x\ry`, 'a table rule and blanks': (n) => `|a|\n|--${fill(' ', n)}x|`, 'a run of brackets': (n) => fill('[', n), 'links that never close': (n) => fill('[a](x', n) }],
  'offersOf (the chips under a reply)': [(reply) => offersOf({ reply, said: '', tasks: [], selected: null }), { 'a run of dotted words': (n) => fill('a.', n) }],
  'marked (a plan step or a card command)': [(text) => marked(text, 'subtext0'), { 'one long word': (n) => fill('a', n) }],
  'routeLine (a line sent from the composer)': [sent, { '/settings, blanks, a break': (n) => `/settings${fill(' ', n)}\nx\ny` }],
  'reduceEditor (^W at the end of a paste)': [wordTakenBack, { 'a long word and one more': (n) => `${fill('a', n)} b` }],
  'addressesIn (a spec and a line)': [addressesIn, { 'a long name with no @': (n) => fill('a', n), 'names and @s': (n) => fill('a@', n) }],
  'casesIn (a Rust file a worker wrote)': [
    casesOf('a.rs'),
    {
      'attributes that never close': (n) => fill('#[test', n),
      'bodies that never close': (n) => fill('#[test]{', n),
      'bodies nested to the middle': (n) => `${fill('#[test]{', n / 2)}${fill('}', n / 2)}`,
      'a string left open, escapes and all': (n) => `#[test]{${fill('"\\', n)}`,
      'a raw string left open': (n) => `#[test]{${fill('r#"', n)}`,
    },
  ],
  'casesIn (a Zig file a worker wrote)': [casesOf('a.zig'), { 'blocks that never close': (n) => fill('test {\n', n), 'a string left open': (n) => `test {${fill('"\\', n)}` }],
  'casesIn (a vitest suite in a source file)': [casesOf('a.ts'), { 'calls that never close': (n) => SUITE + fill('test(', n), 'a template left open': (n) => `${SUITE}test(${fill('`\\', n)}` }],
  'JS.cases (a test file a worker wrote)': [(text) => JS.cases(text), { 'tables that never close': (n) => fill('it .each(', n), 'conditions that never close': (n) => fill('it.skipIf(', n), 'conditions closed with no call': (n) => `${fill('it.runIf((', n / 2)}${fill(')', n / 2)}` }],
  'caseNames (a test file a worker wrote)': [(text) => caseNames(text, JS), { 'titles left open': (n) => fill("it('", n), 'calls with nothing on their line': (n) => fill('it(\n', n), 'a long title': (n) => `it('${fill('a', n)}` }],
  'testAliases and importsOf (a test file a worker wrote)': [(text) => [testAliases(text), importsOf(text)], { 'bindings with no test': (n) => fill('const a = ', n), 'imports that never close': (n) => fill('import {', n), 'blanks after an import': (n) => `import ${fill(' ', n)}x` }],
  'bothInsertions (a doc two tasks added to)': [bothInsertions, { 'marker lines and no end': (n) => fill('<<<<<<<\n|||||||\n', n), 'openers and no base': (n) => fill('<<<<<<< a\nx\n', n) }],
  'ratchetOf (a declaration a worker wrote)': [moved, { 'many checks': (n) => declared(n, 'checks', (i) => `{"name":"check ${String(i)}","run":"npm test"}`), 'many rules': (n) => declared(n, 'ask', (i) => `"never touch f${String(i)}.ts"`) }],
  'ranNothing (what a check printed)': [(stdout) => ranNothing({ exit: 0, stdout, stderr: '' }), { 'ignored tests on one line, a return': (n) => `test result: ok. 0 passed; 0 failed;\n${fill('test a ... ignored', n)}\r` }],
  'causeOf (why a task failed)': [causeOf, { 'reports and no reason': (n) => fill('no report ', n) }],
  'FOLDER_ACCESS (a room’s opening screen)': [(screen) => FOLDER_ACCESS.screen.test(screen), { 'the heading and no choice': (n) => fill('Folder access ', n) }],
  'denoTests (a deno.json a worker wrote)': [denoTests, { 'task tables that never close': (n) => fill('"tasks": {\n', n) }],
  'hunksOf (a diff of a worker’s branch)': [hunksOf, { 'one long hunk': (n) => `@@ -0,0 +1,${String(n)} @@\n${fill('+a\n', n)}` }],
  'without (the lines a tester took out)': [lost, { 'distinct lines': (n) => Array.from({ length: Math.ceil(n / 8) }, (_, i) => `l${String(i)}`).join('\n') }],
  'scanSource (a file the repo map reads)': [
    scanSource,
    {
      'quotes left open, escapes and all': (n) => fill("'\\", n),
      'a template left open': (n) => fill('`\\', n),
      'substitutions that never close': (n) => fill('`${', n),
      'slashes and classes on one line': (n) => fill('(/[', n),
      'clauses that never close': (n) => fill('import {a,', n),
      'lists that never close': (n) => fill('export {a,', n),
    },
  ],
};

describe('every reader of long output is linear in it (row 41)', () => {
  afterAll(() => {
    rmSync(checkout, { recursive: true, force: true });
  });
  for (const [name, [read, shapes]] of Object.entries(READERS)) {
    it(`${name} stays under the slow-loop ceiling`, () => {
      expect(slowShapes(() => read, shapes)).toEqual([]);
    }, 300_000);
  }

  // The weighing itself: were the builtins not weighed, every reader above would pass on nothing. One that seeks from
  // every 64th place to the end reads the square of the line over 64 — 50,041,250 at 80,000 chars.
  it('names a reader that rescans its line from each place in it', () => {
    const rescans: Read = (text) => {
      for (let at = 0; at < text.length; at += 64) text.indexOf('z', at);
    };
    expect(slowShapes(() => rescans, { 'one long word': (n) => fill('a', n) })).toEqual(['one long word: 50041250 reads at 80000 chars, past 30720000']);
  });
});
