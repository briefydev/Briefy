// A pick on the picker (16.5): for you it is the front, for a role it is that role's choice. Either way the
// daemon's answer is said and the list is read again, so the marks and the role rows the picker draws are the
// daemon's, never the ones the client connected with.
import { frontListResult, type FrontListResult } from '../core/rpc.js';
import type { Result } from '../core/result.js';
import type { Role } from '../core/roles.js';
import type { Client } from '../ui/client.js';

type Deps = {
  readonly client: Pick<Client, 'call'>;
  readonly say: (text: string) => void;
  readonly fronts: () => FrontListResult | null;
  readonly setFronts: (fronts: FrontListResult) => void;
  /** A frame is due: the refetched list is what the open picker draws its `✓` from (§6).
   *
   *  It is a dependency of this function rather than of its caller because the caller cannot see the moment
   *  that needs it. The list lands on a promise, long after the key that asked for it; with the picker staying
   *  open, the tick sat on the row it had been on until the next keystroke moved it — which is exactly what
   *  "it did not save" looks like from a chair (found by driving it, R27). */
  readonly changed: () => void;
  readonly picked?: () => void;
  /** Whether an answer is under way, which a choice for the chat waits for. */
  readonly busy: () => boolean;
};

type Chosen = FrontListResult['fronts'][number];

export type Picks = {
  readonly pick: (index: number, role: Role) => Promise<void>;
  /** The daemon's list read again and drawn: after a pick, and when a sign-in has answered what it offers
   *  (`models.discovered`, 2026-09-16) — the list an open picker draws is the daemon's now, not the one this
   *  client connected with (R29). */
  readonly refetch: () => Promise<void>;
};

export const createPicks = (d: Deps): Picks => {
  /** The chat's choice the daemon has not made yet: its row stays ticked over a list read meanwhile. */
  let next: string | null = null;
  const refetch = async (): Promise<void> => {
    const list = await d.client.call('front.list');
    const parsed = list.ok ? frontListResult.safeParse(list.value) : null;
    if (!parsed?.success) return;
    d.setFronts(parsed.data);
    if (next === null) d.changed();
    else ticked(next);
  };
  const ticked = (id: string): void => {
    const now = d.fronts();
    if (now) d.setFronts({ ...now, chosen: true, fronts: now.fronts.map((f) => ({ ...f, selected: f.id === id })) });
    d.changed();
  };
  /** In its turn behind the lines already sent, as a typed `/use` is: another chat opened now would close this one in
   *  the middle of its answer. */
  const forChat = async ({ id, short, model }: Chosen): Promise<Result<unknown, string>> => {
    next = id;
    // The row is ticked as it is pressed; the daemon's own list, read after its answer, corrects one it refused.
    ticked(id);
    if (d.busy()) d.say(`${short === '' ? model : short} answers next, after this answer`);
    const made = await d.client.call('front.select', { id, queued: true });
    if (next === id) next = null;
    return made;
  };
  return {
    refetch,
    pick: async (index, role) => {
      const chosen = d.fronts()?.fronts[index];
      if (!chosen) return;
      const r = role === 'front' ? await forChat(chosen) : await d.client.call('role.set', { role, id: chosen.id });
      if (!r.ok) d.say(`rejected: ${r.error}`);
      else if (typeof r.value === 'string') d.say(r.value);
      await refetch();
      if (r.ok) d.picked?.();
    },
  };
};

/** The first run, when the default already rides a plan sign-in: nothing is asked — the ticked row is kept the way
 *  Enter on it keeps it (`front.select` writes the choice), and the room says, in the pick's own words, whether it
 *  answers, and how to change it. An api-key or local default, or `briefy pick`, still asks. */
export const keepSignedIn = async (client: Pick<Client, 'call'>, list: FrontListResult | null): Promise<{ readonly list: FrontListResult | null; readonly note: string | null }> => {
  // A CLI whose own status says signed out is not kept unasked (2026-12-11): the picker shows it so, and its pick signs in.
  const ticked = list === null || list.chosen ? undefined : list.fronts.find((f) => f.selected && f.quota === 'plan' && f.login?.signedIn !== false);
  if (list === null || ticked === undefined) return { list, note: null };
  const r = await client.call('front.select', { id: ticked.id, unasked: true });
  // The pick's own words (`front.select`): whether it answered its one word, or what its CLI said — never "ready" over a row
  // that did not answer (live drive, 2026-12-11).
  return r.ok ? { list: { ...list, chosen: true }, note: `${String(r.value)} · /model to change` } : { list, note: null };
};
