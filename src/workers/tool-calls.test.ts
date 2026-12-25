// A call read the same way on every route (2026-11-16): what a shell runs, what a file tool writes, what a patch touches.
import { describe, expect, it } from 'vitest';
import { commandOf, patchedFiles, writtenBy } from './tool-calls.js';

describe('a tool call, whichever route made it', () => {
  it('runs the command line of each route’s shell, and of no other tool', () => {
    expect(['Bash', 'bash', 'command', 'Read'].map((tool) => commandOf(tool, { command: 'ls' }))).toEqual(['ls', 'ls', 'ls', null]);
    expect(commandOf('Bash', 'ls')).toBeNull();
  });

  it('writes the file each route’s file tool names', () => {
    expect(['Write', 'Edit', 'MultiEdit', 'Read', 'constructor'].map((tool) => writtenBy(tool, { file_path: '/w/a.ts' }))).toEqual(['/w/a.ts', '/w/a.ts', '/w/a.ts', null, null]);
    expect(writtenBy('NotebookEdit', { notebook_path: 'n.ipynb' })).toBe('n.ipynb');
    expect(['write_file', 'edit_file', 'read_file'].map((tool) => writtenBy(tool, { path: 'src/a.ts' }))).toEqual(['src/a.ts', 'src/a.ts', null]);
  });

  it('reads a patch as every file it adds, updates, deletes or moves to, from the checkout', () => {
    const patch = ['*** Begin Patch', '*** Add File: note.txt', '+hi', '*** Update File: src/a.ts', '*** Move to: src/b.ts', '@@', '-a', '+b', '  *** Delete File: /w/old.ts', '*** End Patch', ''].join('\n');
    expect(patchedFiles(patch, '/w')).toEqual(['/w/note.txt', '/w/src/a.ts', '/w/src/b.ts', '/w/old.ts']);
    expect(patchedFiles('no patch here', '/w')).toEqual([]);
  });
});
