// **A tool server that did not start is named on the task**, once, with what Codex said of it. Codex reports each server's
// start on its thread and waits for none but a required one, so the report can come while a turn already runs.
import { z } from 'zod';
import type { AppServer, Notice } from '../providers/codex-app.js';
import { secretsHidden } from '../providers/keys.js';
import type { WorkerEvent } from './adapter.js';
import { setupRow } from './setup-said.js';

const REPORT = z.object({ threadId: z.string(), name: z.string(), status: z.string(), error: z.string().nullish() });
const reportIn = ({ method, params }: Notice): z.infer<typeof REPORT> | undefined => (method === 'mcpServer/startupStatus/updated' ? REPORT.safeParse(params).data : undefined);

type Report = z.infer<typeof REPORT>;
/** The thread whose servers these are. `hidden`: Codex's words without the credentials of their entries, which it can quote. */
type On = { readonly id: string; readonly hidden: (said: string) => string };

const lineOf = ({ hidden }: On, { name, status, error }: Report): string =>
  status === 'failed' ? `the tool server “${name}” did not start here: ${secretsHidden(hidden(error ?? 'Codex gave no reason'))}` : `the tool server “${name}” had not started when this turn ended`;

export type ServerStarts = {
  /** Hears a server's reports, from before a thread opens on it: the first can come with the thread itself. */
  readonly hear: (server: AppServer) => void;
  /** A turn on that thread, with a row before the event that follows a report. */
  readonly along: (turn: AsyncIterable<WorkerEvent>, on: On) => AsyncGenerator<WorkerEvent>;
  readonly close: () => void;
};

/** One worker's: for all its turns, a server is named once as still starting and once as failed. */
export const serverStarts = (): ServerStarts => {
  const reports = new Map<string, Report>(), named = new Set<string>();
  let off: (() => void) | undefined;
  /** Those to name now: what failed, and at the turn's end what still starts. */
  const fresh = (threadId: string, ended: WorkerEvent['type']): readonly Report[] =>
    [...reports.values()].filter((r) => {
      const as = `${r.status} ${r.name}`, due = r.status === 'failed' || (r.status === 'starting' && ended === 'output');
      if (r.threadId !== threadId || !due || named.has(as)) return false;
      named.add(as);
      return true;
    });
  return {
    hear: (server) => {
      off?.(); reports.clear();
      off = server.watch((n) => { const report = reportIn(n); if (report !== undefined) reports.set(`${report.threadId} ${report.name}`, report); });
    },
    along: async function* along(turn, on) {
      for await (const event of turn) {
        const lines = fresh(on.id, event.type).map((r) => lineOf(on, r));
        if (lines.length > 0) yield setupRow(lines);
        yield event;
      }
    },
    close: () => { off?.(); off = undefined; },
  };
};
