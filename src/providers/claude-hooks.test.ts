import { describe, expect, it } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { plainIn } from './claude-plain.js';

// The shape the CLI reports a hook in, as runs read it: the name begins with its event.
const HOOK = { hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', uuid: '00000000-0000-4000-8000-000000000000', session_id: 's' } as const;
type Ran = { readonly outcome: 'success' | 'error' | 'cancelled'; readonly exit_code?: number; readonly stdout?: string; readonly stderr?: string; readonly hook_name?: string };
const response = (o: Ran): SDKMessage =>
  ({ type: 'system', subtype: 'hook_response', ...HOOK, ...(o.hook_name === undefined ? {} : { hook_name: o.hook_name }), output: o.stdout ?? '', stdout: o.stdout ?? '', stderr: o.stderr ?? '', outcome: o.outcome, ...(o.exit_code === undefined ? {} : { exit_code: o.exit_code }) });
const answered = (json: Readonly<Record<string, unknown>>): SDKMessage => response({ outcome: 'success', exit_code: 0, stdout: JSON.stringify(json) });
const texts = (m: SDKMessage): readonly string[] => plainIn(m, {}).map((e) => (e.type === 'unmodeled' ? `${e.kind}: ${e.text}` : e.type));

// The CLI's own hook events are known: shown as what they mean, never as their JSON.
describe('the CLI’s hooks in the chat', () => {
  it('says nothing for a hook starting, at work, or done well with nothing for the user', () => {
    expect([
      texts({ type: 'system', subtype: 'hook_started', ...HOOK }),
      texts({ type: 'system', subtype: 'hook_progress', ...HOOK, stdout: 'loading', stderr: '', output: 'loading' }),
      texts(response({ outcome: 'success', exit_code: 0, stdout: 'context loaded' })),
    ]).toEqual([[], [], []]);
  });

  it('shows a hook’s message for the user, on success too', () => {
    expect(texts(answered({ systemMessage: 'Using the staging database' }))).toEqual(['hook: The SessionStart:startup hook says: Using the staging database']);
  });

  it('names the hook and what it did where it failed, passed on its exit 2, stopped, refused or was cancelled', () => {
    expect([
      texts(response({ outcome: 'error', exit_code: 1, stderr: 'direnv: not found\n' })),
      texts(response({ outcome: 'error', exit_code: 2, stderr: 'the cache is cold' })),
      texts(answered({ continue: false, stopReason: 'out of budget', systemMessage: 'Budget reached' })),
      texts(answered({ decision: 'block', reason: 'tests are red' })),
      texts(answered({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no pushes' } })),
      texts(response({ outcome: 'cancelled' })),
    ]).toEqual([
      ['hook: The SessionStart:startup hook failed (exit 1): direnv: not found'],
      ['hook: The SessionStart:startup hook exited 2: the cache is cold'],
      ['hook: The SessionStart:startup hook stopped the work: out of budget', 'hook: The SessionStart:startup hook says: Budget reached'],
      ['hook: The SessionStart:startup hook blocked: tests are red'],
      ['hook: The SessionStart:startup hook refused: no pushes'],
      ['hook: The SessionStart:startup hook was cancelled: it said nothing'],
    ]);
  });

  it('names the event as well where the hook’s name does not begin with it', () => {
    expect(texts(response({ outcome: 'error', exit_code: 1, stderr: 'boom', hook_name: 'lint.sh' }))).toEqual(['hook: The SessionStart hook lint.sh failed (exit 1): boom']);
  });

  it('still shows a system message it does not know as it came', () => {
    const unknown = { type: 'system', subtype: 'hook_rewound', ...HOOK } as unknown as SDKMessage;
    expect(texts(unknown)).toEqual([`system/hook_rewound: ${JSON.stringify(unknown)}`]);
  });
});
