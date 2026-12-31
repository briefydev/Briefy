import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { toolHome } from '../core/paths.js';
import type { DeclaredCheck } from '../harness/checks.js';
import { shellJail } from '../harness/shell.js';
import { checkJail } from '../workers/shared-checks.js';
import { onHost } from '../workers/jail-fixture.js';
import { commitFiles, tempRepo } from '../workers/fixture.js';
import { CHECKING, turnCheck, type Checking, type Ran } from './turn-check.js';
import type { Launch } from './types.js';

const CHECK: DeclaredCheck = { name: 'test', run: 'cargo test' };
const RED: Ran = { ok: false, output: 'test result: FAILED. 1 failed' };

/** The variables a jail's wrapping names before the command, by name. */
const named = (args: readonly string[]): ReadonlyMap<string, string> =>
  new Map(args.flatMap((arg) => { const at = arg.indexOf('='); return at > 0 && !arg.startsWith('-') ? [[arg.slice(0, at), arg.slice(at + 1)] as const] : []; }));
const homesOf = (args: readonly string[]): readonly (string | undefined)[] => { const env = named(args); return [env.get('CARGO_HOME'), env.get('GOMODCACHE')]; };
const TOOL_HOMES = (): readonly string[] => [join(toolHome(), 'cargo'), join(toolHome(), 'go', 'pkg', 'mod')];

/** A turn that edits a file, its check red now and green on the files it began with: the cache each run was given. */
const caches = async (launch: Launch | undefined): Promise<{ readonly due: string | null; readonly given: readonly (string | undefined)[] }> => {
  const cwd = await tempRepo(), bus = createBus(), given: (string | undefined)[] = [];
  let read: Promise<unknown> = Promise.resolve();
  const files: Checking['files'] = (at) => { const tree = CHECKING.files(at); read = tree; return tree; };
  const checking: Checking = { run: (_cwd, _c, on) => { given.push(on.cache); return Promise.resolve(on.tree === undefined ? RED : { ok: true, output: '' }); }, files };
  const check = turnCheck({ bus, turnId: 't1', cwd, checks: Promise.resolve([CHECK]), launch }, checking);
  // The files the turn began with are read before its first call, as a real turn's are while the model answers: a call
  // heard during that read voids it (`turnCheck` `taken`), and no run on the files before would follow.
  await setImmediate();
  await read;
  await setImmediate();
  bus.emit({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'edit', input: { path: 'src/main.rs' } });
  await writeFile(join(cwd, 'main.rs'), 'fn main() {}\n');
  const due = await check.due();
  check.off();
  return { due, given };
};

describe('where a turn-end check reads the downloads', () => {
  it('reads Briefy’s tool home after a turn in the sandbox, and your own after one as you or one that said none, in the run on the files before too', async () => {
    const [boxed, yours, unsaid] = await Promise.all([caches('sandbox'), caches('yours'), caches(undefined)]);
    expect([boxed.given, yours.given, unsaid.given]).toEqual([[tmpdir(), tmpdir()], [undefined, undefined], [undefined, undefined]]);
    // A red the change made is sent back whichever home was read.
    expect([boxed.due, yours.due, unsaid.due].map((said) => said?.includes('test result: FAILED'))).toEqual([true, true, true]);
  });

  onHost('names the tool home’s Cargo and Go folders to the look and to its copy where given the cache, and neither where not', async () => {
    const cwd = await tempRepo();
    const [look, open] = await Promise.all([shellJail(cwd, tmpdir()), shellJail(cwd)]);
    const [copy, plain] = [checkJail(cwd, { cache: tmpdir() }), checkJail(cwd)];
    const argsOf = (jail: typeof look): readonly string[] => (jail.ok ? jail.value.wrap('/bin/sh', ['-c', 'true']).args : []);
    expect([look.ok, copy.ok]).toEqual([true, true]);
    expect([homesOf(argsOf(look)), homesOf(argsOf(copy))]).toEqual([TOOL_HOMES(), TOOL_HOMES()]);
    expect([homesOf(argsOf(open)), homesOf(argsOf(plain))]).toEqual([[undefined, undefined], [undefined, undefined]]);
  });

  onHost('keeps a really red check red with either home', async () => {
    const cwd = await tempRepo(), check = { name: 'test', run: 'grep -q ok state.txt || { echo "FAILED: state"; exit 1; }' };
    await commitFiles(cwd, { 'state.txt': 'bad\n' }, 'the project');
    const [inBox, asYou] = [await CHECKING.run(cwd, check, { cache: tmpdir() }), await CHECKING.run(cwd, check, {})];
    expect([inBox?.ok, inBox?.unrun, asYou?.ok, asYou?.unrun]).toEqual([false, undefined, false, undefined]);
    expect([inBox?.output, asYou?.output].map((out) => out?.includes('FAILED: state'))).toEqual([true, true]);
  }, 60_000);
});
