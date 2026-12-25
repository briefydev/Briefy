// What a first commit would take, counted by git itself and without writing anything into the folder.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countFiles, inspect } from './inspect.js';
import { repoInside } from '../workers/fixture.js';
import { turnsFolder } from '../workers/jail-turn.js';
import { useKeptOut } from '../core/secrets.js';
import { INIT } from '../core/budgets.js';

const NODE_MODULE_FILES = 50;
const VALUE = 'kept-out-fixture-value-0123456789';
/** What `inspect` makes of `root` with `src/config.ts` holding `VALUE`, known as a secret's value. */
const knowingIn = async (root: string): ReturnType<typeof inspect> => {
  writeFileSync(join(root, 'src', 'config.ts'), `export const db = "${VALUE}";\n`);
  useKeptOut([{ said: 'the value of DB_PASSWORD', value: VALUE }]);
  try { return await inspect(root); } finally { useKeptOut([]); }
};

const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'briefy-inspect-fx-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'node_modules', 'big'), { recursive: true });
  writeFileSync(join(root, '.env'), 'SECRET=live\n');
  writeFileSync(join(root, 'server.pem'), 'key\n');
  writeFileSync(join(root, 'package.json'), '{"name":"f"}\n');
  writeFileSync(join(root, 'src', 'a.ts'), 'x\n');
  for (let i = 0; i < NODE_MODULE_FILES; i += 1) writeFileSync(join(root, 'node_modules', 'big', `f${String(i)}.js`), 'x\n');
  return root;
};

describe('what the card is told before the first commit', () => {
  it('takes the source, skips the bulk, and names the secrets it kept out', async () => {
    const root = fixture();
    const r = await inspect(root);
    expect(r.probed).toBe(true);
    expect(r.takes).toBe(2);
    // The count is git's own, not ours: `--ignored=matching` would collapse this to one line.
    expect(r.skips.find((s) => s.name === 'node_modules')?.count).toBe(NODE_MODULE_FILES);
    expect(r.protected).toEqual(['.env', 'server.pem']);
    // Nothing the ignore file missed: `risky` is the loud case and this folder is not it.
    expect(r.risky).toEqual([]);
  });

  // A secret is one by what it holds as well as by its name: a first commit would take it whatever it is called.
  it('names a file of any name that holds a value of the person’s environment or a credential in its vendor’s format', async () => {
    const root = fixture();
    writeFileSync(join(root, 'deploy.sh'), `export GH=ghp_${'c'.repeat(36)}\n`);
    expect((await knowingIn(root)).risky).toEqual(['src/config.ts', 'deploy.sh']);
  });

  // The read is bounded while a client waits: the small files first, and what is past the budget named, never read.
  it('reads the files that fit in its budget, smallest first, and names the larger ones it did not read', async () => {
    const root = fixture();
    writeFileSync(join(root, 'data.bin'), '');
    truncateSync(join(root, 'data.bin'), INIT.secretReadBytes);
    const r = await knowingIn(root);
    expect([r.risky, r.unread]).toEqual([['src/config.ts'], ['data.bin']]);
  });

  // The daemon was started in a scratch folder the owner then deleted; git read its own cwd before the folder
  // it was asked about, and every probe after that said `Unable to read current working directory` — shown as a
  // macOS privacy refusal (2026-09-16). The probe runs in the folder it asks about, wherever the process stands.
  it('answers for the folder it is asked about while the process stands in a folder that is gone', async () => {
    const root = fixture();
    const gone = mkdtempSync(join(tmpdir(), 'briefy-inspect-gone-'));
    const was = process.cwd();
    process.chdir(gone);
    rmSync(gone, { recursive: true, force: true });
    try {
      expect((await inspect(root)).takes).toBe(2);
    } finally {
      process.chdir(was);
    }
  });

  // "not now" has to mean it. Nothing may be written into the folder to produce the numbers.
  it('leaves the folder bit-identical', async () => {
    const root = fixture();
    const before = readdirSync(root).sort();
    await inspect(root);
    await countFiles(root);
    expect(readdirSync(root).sort()).toEqual(before);
    expect(before).not.toContain('.gitignore');
    expect(before).not.toContain('.git');
  });

  // Its own git went nowhere: four were left in the owner's temp dir by 2026-10-07, one per offer (task row 83).
  it('takes its own probe away with it', async () => {
    const root = fixture();
    const probes = (): readonly string[] => [tmpdir(), turnsFolder()].flatMap((dir) => (existsSync(dir) ? readdirSync(dir) : [])).filter((name) => name.startsWith('briefy-inspect-') || name.startsWith(`${String(process.pid)}-inspect-`));
    const before = probes();
    expect((await inspect(root)).probed).toBe(true);
    expect(probes()).toEqual(before);
  });

  // With `--untracked-files=all`, a directory that still arrives whole is one git refused to descend into.
  // A folder git could not be read is not an empty one. Before this was told apart, a failed probe read as
  // `takes: 0` and took the born-for-free branch, which committed everything in it (R20 review).
  it('says it could not tell, rather than saying there is nothing there', async () => {
    const gone = join(tmpdir(), 'briefy-inspect-missing-', 'nope');
    const r = await inspect(gone);
    expect(r.probed).toBe(false);
    expect(r.takes).toBe(0);
  });

  it('finds a repo hiding inside the folder', async () => {
    const root = fixture();
    repoInside(root, 'inner');
    expect((await inspect(root)).nested).toEqual(['inner/']);
  });

  it('counts outside the generated directories, never the bulk inside them', async () => {
    const root = fixture();
    // server.pem, package.json, src/a.ts — never the fifty under node_modules, and not the dotfiles: this is
    // the shared walker, which skips them. The number the card shows is git's, and it counts `.env` too.
    expect(await countFiles(root)).toBe(3);
    expect((await inspect(root)).skips.some((s) => s.name === '.env')).toBe(true);
  });
});
