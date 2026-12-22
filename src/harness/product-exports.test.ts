import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

const script = new URL('../../scripts/product-exports.mjs', import.meta.url);
const staged = 'src/harness/not-wired.ts';
// Keep unrelated historical findings present, as knip reports them, while guarding the connected reader.
const historical = [...readFileSync(script, 'utf8').matchAll(/^\s+'(src\/[^']+)',?$/gmu)]
  .map((match) => match[1] ?? '').filter((key) => key !== staged);

/** Execute the real script with knip's report supplied at its process boundary; start no child process. */
const judged = async (keys: readonly string[]): Promise<{ readonly code: string | number | null | undefined; readonly output: string }> => {
  vi.resetModules();
  const issues = keys.map((key) => {
    const [file, name] = key.split('#');
    return name === undefined ? { file, files: [file] } : { file, exports: [{ name }] };
  });
  vi.mocked(execFileSync).mockReturnValue(JSON.stringify({ issues }));
  const output: string[] = [];
  let code: string | number | null | undefined;
  const stopped = new Error('product script exited');
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((text) => { output.push(String(text)); return true; });
  const exit = vi.spyOn(process, 'exit').mockImplementation((status) => { code = status; throw stopped; });
  try {
    await import(script.href);
  } catch (cause: unknown) {
    if (cause !== stopped) throw cause;
  } finally {
    write.mockRestore();
    exit.mockRestore();
  }
  return { code, output: output.join('') };
};

afterEach(() => { vi.restoreAllMocks(); });

describe('staged product implementations', () => {
  it('allows named fixtures while rejecting unrelated unused exports, a mounted screen\'s among them', async () => {
    const accepted = await judged([...historical, 'src/evals/shared/card-close.ts#closed', 'src/evals/shared/card-close.ts']);
    expect(accepted.code, accepted.output).toBe(0);
    expect(accepted.output).not.toContain(staged);

    for (const extra of [staged, 'src/harness/unrelated.ts', `${staged}#unexpected`, 'src/ui/screens/row-menu.ts#drawRowMenu']) {
      const refused = await judged([...historical, extra]);
      expect(refused.code, refused.output).toBe(1);
      expect(refused.output).toContain(extra.split('#').at(-1));
      expect(refused.output).toContain('product export with no caller but a test');
    }
  });
});
