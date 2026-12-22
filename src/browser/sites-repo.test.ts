import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitModule, moduleFile, readyRepo, renderModule, revertModule } from './sites-repo.js';
import { gitIn, tempDir } from '../workers/fixture.js';
import { describe, expect, it } from 'vitest';

const GOOD = "export const origin = 'https://app.example';\nexport const goals = { 'add milk': () => [{ step: 'click', role: 'button', name: 'Add' }] };\nexport const test = (ctx: { tree: string }) => ctx.tree.includes('button \"Add\"');\n";
const BAD = "export const origin = 'https://app.example';\nexport const goals = { 'add milk': () => 'not steps' };\n";

const check = (dir: string): { readonly status: number; readonly out: string } => {
  try {
    return { status: 0, out: execFileSync(process.execPath, ['check.ts'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) };
  } catch (e: unknown) {
    return { status: 1, out: typeof e === 'object' && e !== null && 'stdout' in e ? String(e.stdout) : '' };
  }
};

describe('the sites repo (T8)', () => {
  it('names a module by the site\'s host and port', () => {
    expect(moduleFile('https://app.example')).toBe('app.example.ts');
    expect(moduleFile('http://127.0.0.1:5173')).toBe('127.0.0.1-5173.ts');
    expect(moduleFile('not a url')).toBe('not-a-url.ts');
  });

  it('renders the module from the site\'s flows: one block per goal, the first named element of each in the test, byte for byte the same for the same rows', () => {
    const add = { goal: 'add milk', steps: '[{"step":"click","role":"button","name":"Add"},{"step":"wait","signal":"idle"}]' };
    const open = { goal: 'open settings', steps: '[{"step":"wait","signal":"idle"},{"step":"click","role":"link","name":"Settings"}]' };
    const one = renderModule('https://app.example', [add]);
    expect(one).toBe(
      [
        'export const origin = "https://app.example";',
        'type Ctx = { goal: string; tree: string };',
        'export const goals: Record<string, (ctx: Ctx) => unknown[]> = {',
        '  // goal: add milk',
        `  "add milk": () => ${add.steps},`,
        '  // end',
        '};',
        'const known = ["button \\"Add\\""];',
        'export const test = (ctx: Ctx): boolean => known.some((k) => ctx.tree.includes(k));',
        '',
      ].join('\n'),
    );
    // A second goal: its block added, its first element known, the first goal's block untouched.
    const two = renderModule('https://app.example', [add, open]);
    expect(two).toContain(one.slice(0, one.indexOf('};')));
    expect(two).toContain('  // goal: open settings\n  "open settings": () => ');
    expect(two).toContain('const known = ["button \\"Add\\"","link \\"Settings\\""];');
    // A goal whose steps name no element adds nothing to what the test knows.
    expect(renderModule('https://app.example', [{ goal: 'idle', steps: '[{"step":"wait","signal":"idle"}]' }])).toContain('const known = [];');
  });

  it('makes the repo once — its README, its check and the declaration committed — and the check refuses a module that is not the shape', async () => {
    const dir = join(await tempDir(), 'sites');
    const made = await readyRepo(dir);
    expect(made).toEqual({ ok: true, value: dir });
    expect(gitIn(dir, ['log', '--oneline'])).toMatch(/^\w+ sites: the repo, its check and its README$/u);
    expect(JSON.parse(readFileSync(join(dir, '.briefy.json'), 'utf8'))).toEqual({ checks: [{ name: 'modules', run: 'node check.ts' }], limits: { spares: 0, here: 1, fanOut: 0 } });
    const readme = readFileSync(join(dir, 'README.md'), 'utf8');
    expect(readme).toContain('Steps, in order: click {ref, does}');
    expect(readme).toContain('type {ref, text}');
    expect(readme).toContain('select {ref, value}');
    // Again: nothing changes, the same repo.
    expect(await readyRepo(dir)).toEqual({ ok: true, value: dir });
    expect(gitIn(dir, ['status', '--porcelain'])).toBe('');
    expect(check(dir).status).toBe(0);
    writeFileSync(join(dir, 'app.example.ts'), GOOD);
    expect(check(dir).status).toBe(0);
    writeFileSync(join(dir, 'bad.example.ts'), BAD);
    const refused = check(dir);
    expect(refused.status).toBe(1);
    expect(refused.out.trim()).toBe('bad.example.ts: no test(), goal "add milk" does not return steps');
  });

  it('commits a rendered module as one commit of the notebook, and puts back one that did not prove', async () => {
    const dir = join(await tempDir(), 'sites');
    await readyRepo(dir);
    writeFileSync(join(dir, 'app.example.ts'), GOOD);
    const first = await commitModule('app.example.ts', 'add milk', dir);
    expect(first.ok).toBe(true);
    expect(gitIn(dir, ['log', '--oneline', '-1'])).toMatch(/ sites: app\.example\.ts — add milk$/u);
    expect(gitIn(dir, ['status', '--porcelain'])).toBe('');
    // A render that did not prove: the file is what the last commit holds again; a fresh file is gone.
    writeFileSync(join(dir, 'app.example.ts'), BAD);
    await revertModule('app.example.ts', dir);
    expect(readFileSync(join(dir, 'app.example.ts'), 'utf8')).toBe(GOOD);
    writeFileSync(join(dir, 'new.example.ts'), BAD);
    await revertModule('new.example.ts', dir);
    expect(existsSync(join(dir, 'new.example.ts'))).toBe(false);
    expect(gitIn(dir, ['status', '--porcelain'])).toBe('');
  });
});
