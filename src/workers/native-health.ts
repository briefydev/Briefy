// A small exec-server status RPC proves its loop is responsive, independently of any long-running command. Any line the
// executor writes proves it as well (`alive`): one late status reply from an executor busy writing, as under a loaded
// machine, closed a working task's executor as `health-timeout`.
import { randomUUID } from 'node:crypto';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';

const EVERY_MS = 1000;
const DEADLINE_MS = 3000;
type Health = { readonly start: () => void; readonly close: () => void; readonly accepts: (line: string) => boolean; readonly alive: () => void };
export const executorHealth = (o: { readonly send: (line: string) => void; readonly failed: () => void }): Health => {
  const id = `briefy-health:${randomUUID()}`;
  let interval: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const close = (): void => { closed = true; clearInterval(interval); clearTimeout(deadline); };
  const ping = (): void => {
    if (closed || deadline !== undefined) return;
    deadline = setTimeout(() => { close(); o.failed(); }, DEADLINE_MS);
    const sent = attempt(() => { o.send(JSON.stringify({ id, method: 'environment/status', params: {} })); });
    if (!sent.ok) { close(); o.failed(); }
  };
  const alive = (): void => { clearTimeout(deadline); deadline = undefined; };
  return {
    alive,
    start: () => { if (!closed && interval === undefined) interval = setInterval(ping, EVERY_MS); },
    close,
    accepts: (line) => {
      const parsed = attempt((): unknown => JSON.parse(line));
      if (!parsed.ok || !isObject(parsed.value) || parsed.value['id'] !== id) return false;
      alive();
      return true;
    },
  };
};
