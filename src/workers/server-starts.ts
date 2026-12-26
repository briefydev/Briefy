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
  /** What to name now of that thread's: what failed, and once its turn `ended` what still starts. Each is given once. */
  readonly fresh: (on: On, o: { readonly ended: boolean }) => readonly string[];
  /** A turn on that thread, with a row before the event that follows a report. */
  readonly along: (turn: AsyncIterable<WorkerEvent>, on: On) => AsyncGenerator<WorkerEvent>;
  readonly close: () => void;
};

/** One worker's or one chat thread's: for all its turns, a server is named once as still starting and once as failed.
 *  `named`: shared by the threads that name each once between them. */
export const serverStarts = (named = new Set<string>()): ServerStarts => {
  const reports = new Map<string, Report>();
  let off: (() => void) | undefined;
  const fresh: ServerStarts['fresh'] = (on, { ended }) =>
    [...reports.values()].flatMap((r) => {
      const as = `${r.status} ${r.name}`, due = r.status === 'failed' || (r.status === 'starting' && ended);
      if (r.threadId !== on.id || !due || named.has(as)) return [];
      named.add(as);
      return [lineOf(on, r)];
    });
  return {
    fresh,
    hear: (server) => {
      off?.(); reports.clear();
      off = server.watch((n) => { const report = reportIn(n); if (report !== undefined) reports.set(`${report.threadId} ${report.name}`, report); });
    },
    along: async function* along(turn, on) {
      for await (const event of turn) {
        const lines = fresh(on, { ended: event.type === 'output' });
        if (lines.length > 0) yield setupRow(lines);
        yield event;
      }
    },
    close: () => { off?.(); off = undefined; },
  };
};
