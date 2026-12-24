// A terminal's environment is held for the work typed there, and none of its values is seen by anything that prints it.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { TerminalEnvironment } from './terminal-env.js';

const VALUE = 'a-value-nobody-prints', SENT = { DEPLOY_TOKEN: VALUE, EMPTY: '', PATH: '/usr/bin:/bin' };

describe('the environment of a terminal', () => {
  it('gives every variable it was sent, an empty one too, and is changed by nobody who read it', () => {
    const held = TerminalEnvironment.from(SENT), read = held?.variables();
    expect(read).toEqual(SENT);
    Object.assign(read ?? {}, { PATH: '/elsewhere' });
    expect(held?.variables()).toEqual(SENT);
  });

  it('shows no variable where it is printed, copied or made into JSON', () => {
    const held = TerminalEnvironment.from(SENT);
    if (held === undefined) throw new Error('nothing was held');
    const shown = [JSON.stringify({ held }), JSON.stringify(Object.assign({}, held)), JSON.stringify(structuredClone(held)), inspect({ held }, { showHidden: true, depth: 9 })];
    expect(shown.filter((text) => text.includes(VALUE) || text.includes('DEPLOY_TOKEN'))).toEqual([]);
    expect(Reflect.ownKeys(held)).toEqual([]);
  });

  it('shows no variable to the runtime’s own console and inspector', () => {
    const script = `import(${JSON.stringify(join(import.meta.dirname, 'terminal-env.ts'))}).then(({ TerminalEnvironment }) => {
      const held = TerminalEnvironment.from(${JSON.stringify(SENT)});
      console.log(held, { held }, [held]);
      console.log(Bun.inspect({ held }, { depth: 9 }));
      console.log('variables held: ' + Object.keys(held.variables()).length);
    })`;
    const shown = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    expect(shown).toContain('variables held: 3');
    expect([VALUE, 'DEPLOY_TOKEN'].filter((text) => shown.includes(text))).toEqual([]);
  });

  it.each([
    ['no object', 'PATH=/bin'], ['nothing', undefined], ['a value that is no text', { PATH: 1 }], ['a variable with no name', { '': 'x' }],
    ['a name that holds an equals sign', { 'A=B': 'x' }], ['a name that holds a NUL', { 'A\0B': 'x' }], ['a value that holds a NUL', { A: 'x\0y' }],
  ])('is not taken from %s', (_what, sent) => {
    expect(TerminalEnvironment.from(sent)).toBeUndefined();
  });
});
