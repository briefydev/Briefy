import { describe, expect, it } from 'vitest';
import { scanSource } from './repo-map-scan.js';

describe('scanSource', () => {
  it('reads every import form, the type-only ones too, with how often the file uses each name', () => {
    const s = scanSource(
      [
        "import { ok, err as fail, type Result } from '../core/result.js';",
        "import type { Store } from '../memory/store.js';",
        "import Default, * as path from 'node:path';",
        "import './side.js';",
        "const lazy = await import('./lazy.js');",
        "const old = require('./old.cjs');",
        'export const run = (s: Store): Result<number, string> => (s ? ok(1) : fail(lazy, old));',
        'export const again = (): Result<number, string> => ok(path.sep.length + import.meta.dirname.length);',
      ].join('\n'),
    );
    expect(s.refs).toEqual([
      { from: '../core/result.js', names: [{ name: 'ok', uses: 2 }, { name: 'err', uses: 1 }, { name: 'Result', uses: 2 }] },
      { from: '../memory/store.js', names: [{ name: 'Store', uses: 1 }] },
      { from: 'node:path', names: [{ name: 'default', uses: 0 }, { name: '*', uses: 1 }] },
      { from: './side.js', names: [{ name: '*', uses: 1 }] },
      { from: './lazy.js', names: [{ name: '*', uses: 1 }] },
      { from: './old.cjs', names: [{ name: '*', uses: 1 }] },
    ]);
    expect(s.exports).toEqual(['run', 'again']);
  });

  it('names every export: declarations, types, lists, the default and what it passes on', () => {
    const s = scanSource(
      [
        'export function plain() {}',
        'export async function later() {}',
        'export function* gen() {}',
        'export class Thing {}',
        'export abstract class Base {}',
        'export interface Shape { a: number }',
        'export type Id = string;',
        'export enum Colour { Red }',
        'export const enum Flag { On }',
        'export declare const declared: number;',
        'export namespace Space {}',
        'const a = 1, b = 2;',
        'export { a, b as bee };',
        "export { c, d as dee } from './cd.js';",
        "export * from './all.js';",
        "export * as ns from './ns.js';",
        "export type { T } from './t.js';",
        'export default a;',
      ].join('\n'),
    );
    expect(s.exports).toEqual(['plain', 'later', 'gen', 'Thing', 'Base', 'Shape', 'Id', 'Colour', 'Flag', 'declared', 'Space', 'a', 'bee', 'c', 'dee', 'ns', 'T', 'default']);
    expect(s.refs).toEqual([
      { from: './cd.js', names: [{ name: 'c', uses: 1 }, { name: 'd', uses: 1 }] },
      { from: './all.js', names: [{ name: '*', uses: 1 }] },
      { from: './ns.js', names: [{ name: '*', uses: 1 }] },
      { from: './t.js', names: [{ name: 'T', uses: 1 }] },
    ]);
  });

  it('reads nothing out of a comment, a string, a template or a regex, and finds the code after each', () => {
    const s = scanSource(
      [
        "// import { gone } from './comment.js';",
        "/* export const hidden = 1; import './block.js'; */",
        `const text = "import { x } from './string.js'";`,
        "const tpl = `export const fake = ${'1'} import('./tpl.js')`;",
        `const re = /import ['"]x['"]/u;`,
        'const half = 4 / 2; export const real = half / 1;',
        'export const nested = `a ${`b ${half}`} c`;',
        "export const after = { import: 1, export: 2 }.import;",
      ].join('\n'),
    );
    expect(s.exports).toEqual(['real', 'nested', 'after']);
    expect(s.refs).toEqual([]);
  });

  it('keeps reading past a clause that is not an import', () => {
    const s = scanSource(["import x = require('./old.js');", 'import {', "export const kept = 1; import { y } from './y.js';"].join('\n'));
    expect(s.exports).toEqual(['kept']);
    expect(s.refs).toEqual([
      { from: './old.js', names: [{ name: '*', uses: 1 }] },
      { from: './y.js', names: [{ name: 'y', uses: 0 }] },
    ]);
  });
});
