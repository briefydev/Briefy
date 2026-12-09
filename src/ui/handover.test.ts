// The editor and the programs the daemon names, with the daemon here and with it on another machine (`briefy --host`):
// a path the daemon names is a path there, so the program that opens it runs there too.
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import type { There } from './client.js';
import { editorOn, handedThere, noEditorThere, runInherited, type Program } from './handover.js';

const THERE: There = { target: 'box', home: '/home/far', run: (p) => ({ command: 'ssh', args: ['box', p.command, ...p.args] }), edit: (args) => ({ command: 'ssh', args: ['box', 'editor', ...args] }) };

describe('a program the daemon names', () => {
  it('opens in your editor here, and in that machine\'s own there', () => {
    expect(editorOn({ EDITOR: 'nvim -p' }, ['+3', '/srv/a.ts'])).toEqual({ command: 'nvim', args: ['-p', '+3', '/srv/a.ts'] });
    expect(editorOn({ EDITOR: 'nvim -p' }, ['+3', '/srv/a.ts'], THERE)).toEqual({ command: 'ssh', args: ['box', 'editor', '+3', '/srv/a.ts'] });
  });

  it('hands a sign-in the terminal where the daemon runs', async () => {
    const handed: Program[] = [];
    const io = { handOver: (p: Program) => { handed.push(p); return Promise.resolve(ok(0)); } };
    await handedThere(io).handOver({ command: 'login', args: [] });
    await handedThere(io, THERE).handOver({ command: 'login', args: ['--device'] });
    expect(handed).toEqual([{ command: 'login', args: [] }, { command: 'ssh', args: ['box', 'login', '--device'] }]);
  });

  it('says a machine with no editor instead of "edited", and only there', () => {
    expect(noEditorThere(ok(127), THERE)).toBe('no editor on box — set EDITOR there, or install vi');
    expect(noEditorThere(ok(127))).toBeNull();
    expect(noEditorThere(ok(0), THERE)).toBeNull();
    expect(noEditorThere(err('spawn ssh ENOENT'), THERE)).toBeNull();
  });

  it.each([['INT', 130], ['TERM', 143]] as const)('reports a program killed by SIG%s as exit %i', async (signal, code) => {
    expect(await runInherited({ command: 'sh', args: ['-c', `kill -${signal} "$$"`] })).toEqual(ok(code));
  });
});
