import { nestedNotes } from './nested-notes.js';
import { tempDir } from './fixture.js';
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';

const BASE = { session_id: 's', transcript_path: '', cwd: '' };
const signal = new AbortController().signal;

const checkout = async () => {
  const dir = await tempDir();
  mkdirSync(join(dir, 'pkg', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'CLAUDE.md'), 'root rule');
  writeFileSync(join(dir, 'pkg', 'CLAUDE.md'), 'pkg rule');
  writeFileSync(join(dir, 'pkg', 'AGENTS.md'), 'not read beside a CLAUDE.md');
  writeFileSync(join(dir, 'pkg', 'deep', 'AGENTS.md'), 'deep rule');
  const hooks = nestedNotes(dir);
  /** What the model is told after a call on `path`. */
  const after = async (path: string, over: { readonly agent_id?: string } = {}): Promise<string> => {
    const said = await hooks.PostToolUse?.[0]?.hooks[0]?.({ ...BASE, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: path }, tool_response: '', tool_use_id: 't', ...over }, 't', { signal });
    const out = said !== undefined && 'hookSpecificOutput' in said ? said.hookSpecificOutput : undefined;
    return out !== undefined && 'additionalContext' in out ? out.additionalContext ?? '' : '';
  };
  const compact = () => hooks.PreCompact?.[0]?.hooks[0]?.({ ...BASE, hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: null }, undefined, { signal });
  return { dir, after, compact };
};

describe('a sub-folder’s instructions', () => {
  it('reach a worker with its first call there, outer folder first, once each, and never the top file', async () => {
    const { dir, after } = await checkout();
    expect(await after(join(dir, 'a.txt'))).toBe('');
    const said = await after(join(dir, 'pkg', 'deep', 'a.txt'));
    expect(said).toMatch(/pkg\/CLAUDE\.md .+\n\npkg rule\n\nContents of .+deep\/AGENTS\.md .+\n\ndeep rule$/u);
    expect(said).not.toMatch(/root rule|not read/u);
    expect(await after('pkg/b.txt')).toBe('');
  });

  it('are told to a sub-agent for itself, and again after the conversation was shortened', async () => {
    const { after, compact } = await checkout();
    await after('pkg/a.txt');
    expect(await after('pkg/a.txt', { agent_id: 'sub' })).toContain('pkg rule');
    await compact();
    expect(await after('pkg/a.txt')).toContain('pkg rule');
  });

  it('are named, not cut, where they are too long for a hook', async () => {
    const { dir, after } = await checkout();
    writeFileSync(join(dir, 'pkg', 'CLAUDE.md'), 'x'.repeat(9001));
    const said = await after('pkg/a.txt');
    expect(said).toContain(`${join(dir, 'pkg', 'CLAUDE.md')} holds project instructions`);
    expect(said).not.toContain('xxx');
  });

  it('are never read through a link, nor from outside the checkout', async () => {
    const { dir, after } = await checkout(), other = await tempDir();
    writeFileSync(join(other, 'CLAUDE.md'), 'someone else’s');
    symlinkSync(other, join(dir, 'linked'));
    mkdirSync(join(dir, 'file'));
    symlinkSync(join(other, 'CLAUDE.md'), join(dir, 'file', 'CLAUDE.md'));
    expect(await Promise.all([after('linked/a.txt'), after('file/a.txt'), after(join(other, 'a.txt'))])).toEqual(['', '', '']);
  });
});
