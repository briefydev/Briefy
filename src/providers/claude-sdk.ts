// The Agent SDK's session, for a Claude on your key: the same small query the installed CLI's own driver gives
// (`claude-protocol.ts`), a line into the running turn included.
import type { UUID } from 'node:crypto';
import { setImmediate as written } from 'node:timers/promises';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Channel } from '../core/channel.js';
import { commandsListed } from '../core/cli-commands.js';
import { fields } from '../core/json.js';
import { TAKES_NONE, takesMode } from './claude-controls.js';
import { lazyClaudeQuery, metadata, type ClaudeQuery } from './claude-protocol.js';
import { matchesTurn, STEERS } from './claude-unasked.js';

let sdk: Promise<typeof import('@anthropic-ai/claude-agent-sdk')> | undefined;
export const loadClaudeSdk = (): NonNullable<typeof sdk> => sdk ??= import('@anthropic-ai/claude-agent-sdk');

/** The SDK's way to take back a line its CLI still holds; its types leave the method out. */
const takesBack = (q: object): q is { readonly cancelAsyncMessage: (uuid: string) => Promise<boolean> } =>
  'cancelAsyncMessage' in q && typeof q.cancelAsyncMessage === 'function';

/** The SDK's own way to put a control to its CLI and hear the answer; its types leave the method out, and its
 *  `setPermissionMode` drops the mode the CLI says it is in. */
const asksCli = (q: object): q is { readonly request: (control: Readonly<Record<string, unknown>>) => Promise<{ readonly response?: unknown }> } =>
  'request' in q && typeof q.request === 'function';

/** Which turn is open, read off what goes in and what comes out: a line steers only into one whose own line has begun and
 *  has no result yet, on a CLI that can cancel a waiting line (`ClaudeProtocol.steer`). */
const openTurn = () => {
  let own: string | undefined, begun = false, steers = false;
  return {
    asked: (m: SDKUserMessage): void => { if (m.priority !== 'next') { own = m.uuid; begun = false; } },
    heard: (m: SDKMessage): void => {
      const said = metadata.safeParse(m), type: string = m.type;
      if (!said.success) return;
      if (type === 'system' && said.data.subtype === 'init') steers = STEERS.every((c) => said.data.capabilities?.includes(c) === true);
      if (type === 'command_lifecycle' && said.data.state === 'started' && own !== undefined && said.data.command_uuid === own) begun = true;
      if (type === 'result' && matchesTurn(said.data, own)) begun = false;
    },
    takes: (): boolean => steers && begun,
  };
};

/** Only switch-off callers construct an SDK runtime; both readers keep their existing options. */
export const sdkClaudeQuery = (prompt: Channel<SDKUserMessage>, options: (sdk: typeof import('@anthropic-ai/claude-agent-sdk')) => Options): ClaudeQuery =>
  lazyClaudeQuery(async () => {
    const runtime = await loadClaudeSdk(), turn = openTurn();
    const lines = async function* (): AsyncGenerator<SDKUserMessage> { for await (const m of prompt) { turn.asked(m); yield m; } };
    // The SDK's stream says that its CLI ended only where it is read, which between two turns it is not.
    let alive = true;
    const given = options(runtime), start = given.spawnClaudeCodeProcess;
    const watched: Options = start === undefined ? given : { ...given, spawnClaudeCodeProcess: (o) => {
      const child = start(o);
      child.once('exit', () => { alive = false; });
      return child;
    } };
    const opened = runtime.query({ prompt: lines(), options: watched }), q: ClaudeQuery = opened;
    // The SDK writes a line a moment after it is pushed, a control at once: a stop would pass a line steered just before it,
    // which then ran after the stop. A stop with no such line waits for nothing.
    let writing: Promise<void> | null = null;
    return {
      next: async () => {
        const next = await q.next().catch((e: unknown) => { alive = false; throw e; });
        if (next.done === true) alive = false; else turn.heard(next.value);
        return next;
      },
      ready: () => opened.initializationResult(),
      permits: (mode) => (asksCli(opened) ? takesMode({ control: async (value) => fields((await opened.request(value)).response), get alive() { return alive; } }, mode) : Promise.resolve(TAKES_NONE)),
      interrupt: async (o) => { if (writing !== null) await writing; return q.interrupt(o); },
      setModel: (model) => q.setModel(model),
      applyFlagSettings: (settings) => q.applyFlagSettings(settings),
      steer: (content, uuid) => {
        if (!turn.takes()) return false;
        prompt.push({ type: 'user', parent_tool_use_id: null, origin: { kind: 'human' }, priority: 'next', message: { role: 'user', content }, uuid: uuid as UUID });
        const wrote: Promise<void> = writing = written().then(() => { if (writing === wrote) writing = null; });
        return true;
      },
      unsteer: async (uuid) => { await writing; return takesBack(opened) && await opened.cancelAsyncMessage(uuid); },
      // The SDK keeps the list its CLI pushes in place of the one its start answered.
      commands: async () => commandsListed({ commands: await opened.supportedCommands() }),
      close: () => { alive = false; return q.close(); },
    };
  });
