// What the CLI that ships with the SDK attaches for a worker in the jail, read off the request bodies a scripted model on
// this machine receives: a file the jail keeps reaches the model by neither layer (the walled words, the CLI's own deny
// rules), and the worker's own file and a drop still do.
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect } from 'vitest';
import { channel, type Channel } from '../core/channel.js';
import { sdkClaudeQuery } from '../providers/claude-sdk.js';
import { STAND_IN, standIn } from '../providers/stand-in-fixture.js';
import { onHost } from './jail-fixture.js';
import { closedRules, walledInbox, walledMentions } from './mention-wall.js';
import { KEPT_WORDS as KEPT, OWN_WORDS as OWN, wallWorld as world } from './wall-fixture.js';

const CLI_MS = 90_000;
const IMAGE_BLOCK = '"type":"image"';

/** One send to the bundled CLI as a worker's send pushes it, and every request body it made. */
const sent = async (o: { readonly home: string; readonly cwd: string; readonly words: string; readonly inbox: (raw: Channel<SDKUserMessage>) => Channel<SDKUserMessage>; readonly deny: readonly string[] }): Promise<string> => {
  const model = await standIn((nth) => ({ words: `seen ${String(nth)}` })), raw = channel<SDKUserMessage>(), inbox = o.inbox(raw);
  const q = sdkClaudeQuery(raw, () => ({ pathToClaudeCodeExecutable: model.binary, cwd: o.cwd, model: STAND_IN, env: { ...process.env, ...model.env, HOME: o.home }, settingSources: [], permissionMode: 'default', settings: { permissions: { deny: [...o.deny] } } }));
  try {
    inbox.push({ type: 'user', message: { role: 'user', content: o.words }, parent_tool_use_id: null, session_id: '' });
    for (let r = await q.next(); r.done !== true && r.value.type !== 'result'; r = await q.next());
    return JSON.stringify(model.asked.map((a) => a.messages));
  } finally { raw.close(); await q.close(); model.close(); }
};
const count = (body: string, of: string): number => body.split(of).length - 1;

onHost('keeps a file the jail keeps from the model by the walled words and by the CLI’s own rules, each alone, and attaches the worker’s own', async () => {
  const { home, worktree, drop, jail } = world(), words = `look at @~/.netrc, @a.ts and @${drop}`;
  // A worker's send asks its words' places before it pushes them (`claude-stream.ts sendOnce`).
  const wall = walledMentions(jail.rules, worktree, home);
  await wall.ready(words);
  const walled = await sent({ home, cwd: worktree, words, inbox: (raw) => walledInbox(raw, wall), deny: [] });
  const denied = await sent({ home, cwd: worktree, words, inbox: (raw) => raw, deny: closedRules(jail) });
  expect([count(walled, KEPT), count(walled, OWN) > 0, count(walled, IMAGE_BLOCK), count(denied, KEPT), count(denied, OWN) > 0], JSON.stringify({ walled, denied }).slice(0, 4000)).toEqual([0, true, 1, 0, true]);
}, CLI_MS);
