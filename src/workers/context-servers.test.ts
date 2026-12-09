import { describe, expect, it } from 'vitest';
import { contextForClaude, contextForCodex, type ContextServer } from './context-servers.js';

const LOCAL: ContextServer = { name: 'code', command: ['index-server', '--mcp', '--root', '.'], url: '' };
const HOSTED: ContextServer = { name: 'hosted', command: [], url: 'https://context.example/mcp' };

describe('context servers in each vendor’s shape', () => {
  it('the SDK gets stdio for a command, http for a url, and each whole server allowed by name', () => {
    expect(contextForClaude([LOCAL, HOSTED])).toEqual({
      mcpServers: { code: { type: 'stdio', command: 'index-server', args: ['--mcp', '--root', '.'] }, hosted: { type: 'http', url: 'https://context.example/mcp' } },
      allowedTools: ['mcp__code', 'mcp__hosted'],
    });
  });

  it('the CLI’s table gets command and args, or url, each approved', () => {
    expect(contextForCodex([LOCAL, HOSTED])).toEqual({
      code: { command: 'index-server', args: ['--mcp', '--root', '.'], default_tools_approval_mode: 'approve' },
      hosted: { url: 'https://context.example/mcp', default_tools_approval_mode: 'approve' },
    });
  });

  it('no servers gives nothing to either', () => {
    expect(contextForClaude([])).toEqual({ mcpServers: {}, allowedTools: [] });
    expect(contextForCodex([])).toEqual({});
  });
});
