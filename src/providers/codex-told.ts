// **What Codex says of the user's tool servers on the thread of an installed chat**: one that did not start is named in the
// chat, once, with no credential of its entry.
import { serverStarts } from '../workers/server-starts.js';
import type { AppServer } from './codex-app.js';
import type { ThreadUnder } from './codex-servers.js';
import { secretsHidden } from './keys.js';
import type { StreamEvent } from './types.js';

export type ServersTold = {
  /** What the chat was told. */
  readonly told: Set<string>;
  /** Before a thread opens on these settings and that process: what it hears from, and leaves out of Codex's words. */
  readonly on: (under: Pick<ThreadUnder, 'hidden'>, server: AppServer) => void;
  readonly safe: (said: string) => string;
  /** A turn of that thread, with a row before the event that follows a report. */
  readonly along: (turn: AsyncIterable<StreamEvent>, thread: { readonly id: string }) => AsyncGenerator<StreamEvent>;
  readonly close: () => void;
};

/** `told`: shared by the threads of one chat. */
export const serversTold = ({ told = new Set<string>() }: { readonly told?: Set<string> } = {}): ServersTold => {
  const starts = serverStarts(told);
  let hidden = (said: string): string => said, from: AppServer | null = null;
  return {
    told, close: starts.close,
    on: (under, server) => {
      hidden = under.hidden ?? hidden;
      if (server !== from) starts.hear(server);
      from = server;
    },
    safe: (said) => secretsHidden(hidden(said)),
    along: async function* along(turn, { id }) {
      for await (const event of turn) {
        yield* starts.fresh({ id, hidden }, { ended: false }).map((text) => ({ type: 'unmodeled', kind: 'setup', text }) as const);
        yield event;
      }
    },
  };
};
