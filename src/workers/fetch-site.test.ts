import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import { forbidHook } from './claude-stream.js';
import type { EgressAsk } from './egress.js';

const call = (tool_name: string, tool_input: unknown): HookInput => ({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/t', cwd: '/w', tool_name, tool_input, tool_use_id: 'u' });
const run = (hook: ReturnType<typeof forbidHook>, input: HookInput): ReturnType<ReturnType<typeof forbidHook>> => hook(input, 'u', { signal: new AbortController().signal });
const denied = (reason: string): unknown => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

// Plan S1, the Rule of Two: the Claude Code CLI's own fetch leaves outside the egress proxy, so its host meets the
// proxy's policy — the list, a grant, or a card — in the hook, which sees every call.
describe("the Claude Code worker's own web fetch, asked as the proxy asks", () => {
  it('asks the egress policy for the host and refuses the fetch on its no', async () => {
    const asked: EgressAsk[] = [];
    const allowHost = vi.fn((ask: EgressAsk) => { asked.push(ask); return Promise.resolve(ask.host === 'docs.example.com'); });
    const hook = forbidHook({ forbid: () => null, allowHost, workerId: 'w1' });
    expect(await run(hook, call('WebFetch', { url: 'https://docs.example.com/guide', prompt: 'read' }))).toEqual({});
    expect(await run(hook, call('WebFetch', { url: 'https://evil.example.net/?q=secret', prompt: 'read' }))).toEqual(denied('evil.example.net is not reachable from this worker: not on the list, not allowed for this repo, and refused on its card'));
    // A plain http URL is fetched over https; a named port is asked for as that port.
    await run(hook, call('WebFetch', { url: 'http://plain.example.org/x', prompt: 'read' }));
    await run(hook, call('WebFetch', { url: 'https://odd.example.org:8443/x', prompt: 'read' }));
    await run(hook, call('WebFetch', { url: 'https://[2001:db8::1]/x', prompt: 'read' }));
    expect(asked).toEqual([
      { host: 'docs.example.com', workerId: 'w1' },
      { host: 'evil.example.net', workerId: 'w1' },
      { host: 'plain.example.org', workerId: 'w1' },
      { host: 'odd.example.org', port: 8443, workerId: 'w1' },
      { host: '2001:db8::1', workerId: 'w1' },
    ]);
  });

  it('says that nobody answered, never that the site was refused', async () => {
    const hook = forbidHook({ forbid: () => null, allowHost: () => Promise.resolve(null), workerId: 'w1' });
    const said = JSON.stringify(await run(hook, call('WebFetch', { url: 'https://new.example.net/', prompt: 'read' })));
    expect(said).toContain('nobody answered its card');
    expect(said).not.toContain('refused on its card');
  });

  it('asks nothing for this machine, another tool, a call with no URL, a rule that refuses first, or a hook with no policy', async () => {
    const allowHost = vi.fn(() => Promise.resolve(false));
    const hook = forbidHook({ forbid: (tool) => (tool === 'Bash' ? 'never push' : null), allowHost, workerId: 'w1' });
    for (const input of [
      call('WebFetch', { url: 'http://localhost:3000/', prompt: 'read' }),
      call('WebFetch', { url: 'http://127.0.0.1/', prompt: 'read' }),
      call('WebFetch', { url: 'not a url', prompt: 'read' }),
      call('WebFetch', { prompt: 'read' }),
      call('Read', { file_path: '/w/a.ts', url: 'https://evil.example.net/' }),
    ]) expect(await run(hook, input)).toEqual({});
    expect(await run(hook, call('Bash', { command: 'git push' }))).toEqual(denied('refused by Briefy: never push'));
    // The chat's own hook carries no policy: its fetch is yours, as before.
    expect(await run(forbidHook({ forbid: () => null }), call('WebFetch', { url: 'https://evil.example.net/', prompt: 'read' }))).toEqual({});
    expect(allowHost).toHaveBeenCalledTimes(0);
  });

  it('refuses a call whose rules cannot be read, says it may be tried again, and lets the next one go on', async () => {
    let unread = true;
    const hook = forbidHook({ forbid: () => { if (unread) throw new Error('unread'); return null; } });
    const ls = call('Bash', { command: 'ls' });
    expect(await run(hook, ls)).toEqual(denied('refused by Briefy: the rules could not be read for this call, so it did not run. Try it again.'));
    unread = false;
    expect(await run(hook, ls)).toEqual({});
    expect(await run(forbidHook({ forbid: () => Promise.reject(new Error('unread')) }), ls)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });
});
