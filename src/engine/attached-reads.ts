// **Read once per attachment** (task row 62): what a client reads back for a task — a worker's timeline
// (`timeline-fetch.ts`), a finished card's change (`peek-fetch.ts`) — is asked once for each task an attachment
// shows, and asked again on the next attachment, which starts with nothing held. One owner of that bookkeeping, so
// the two reads cannot come to count attachments differently (R7).
import type { z } from 'zod';
import type { Client } from '../ui/client.js';
import { sameFields } from '../core/json.js';
import { THEMES } from '../core/theme.js';
import type { TabKey } from './attach.js';

export const oncePerAttachment = (o: {
  /** The attachment the session is on now (`attached_seq`). */
  readonly seq: () => number;
  /** The tasks to read, as the screen holds them now. */
  readonly wanted: () => readonly string[];
  /** Read one task for this attachment; an answer that lands under a later one is the reader's to drop. */
  readonly read: (taskId: string, seq: number) => void;
}): (() => void) & { readonly retain: (ids: ReadonlySet<string>) => void; readonly forget: (ids: readonly string[]) => void } => {
  let asked = { seq: -1, tasks: new Set<string>() };
  const run = (): void => {
    const seq = o.seq();
    if (seq !== asked.seq) asked = { seq, tasks: new Set() };
    for (const taskId of o.wanted()) {
      if (asked.tasks.has(taskId)) continue;
      asked.tasks.add(taskId);
      o.read(taskId, seq);
    }
  };
  return Object.assign(run, {
    /** Forget history with no remaining owner, so reopening it reads a fresh window. */
    retain: (ids: ReadonlySet<string>): void => { for (const id of asked.tasks) if (!ids.has(id)) asked.tasks.delete(id); },
    /** Forget these, so the next time they are wanted they are read again: work running again (`peek-fetch.ts`). */
    forget: (ids: readonly string[]): void => { for (const id of ids) asked.tasks.delete(id); },
  });
};

/** **One pending call, however many ask** (task row 112): the diff pane, its open files and the cards' peeks all read
 *  `task.hunks`, and each asked git on its own for the same answer. Each reader asks through its own `asker`: a call
 *  already on its way for the same method, params and `scope` — the attachment it was asked under — is the one another
 *  reader waits on. The same reader asking again is news (what it watches moved since), so that ask goes out afresh
 *  and is the one later readers wait on. A new attachment is a new scope, so a project you moved to asks its own. */
export const sharedCalls = (client: Pick<Client, 'call'>, scope: () => string): ((asker: string) => Pick<Client, 'call'>) => {
  const pending = new Map<string, { readonly answer: ReturnType<Client['call']>; readonly by: Set<string> }>();
  return (asker) => ({
    call: (method, params) => {
      const key = JSON.stringify([scope(), method, params ?? null]);
      const held = pending.get(key);
      if (held !== undefined && !held.by.has(asker)) {
        held.by.add(asker);
        return held.answer;
      }
      const by = new Set([asker]);
      const answer = client.call(method, params).finally(() => {
        if (pending.get(key)?.by === by) pending.delete(key);
      });
      pending.set(key, { answer, by });
      return answer;
    },
  });
};

/** **The newest answer wins, per folder** (task row 112): every ask takes a ticket from one counter, and an answer
 *  lands only where no newer ticket has landed for its folder. Per folder, because a late answer for the project
 *  you left still belongs in that project's cache, whatever the project you moved to has drawn since. A folder's
 *  watermark is needed only while its calls can race: `done` retires it after the last outstanding ticket. */
export const newestWins = (): {
  readonly ask: (folder: string) => number;
  readonly lands: (ticket: number, folder: string) => boolean;
  readonly done: (ticket: number, folder: string) => void;
  readonly size: number;
} => {
  let sent = 0;
  const folders = new Map<string, { readonly pending: Set<number>; drawn: number }>();
  return {
    get size() { return folders.size; },
    ask: (folder) => {
      const held = folders.get(folder) ?? { pending: new Set<number>(), drawn: 0 };
      const ticket = sent += 1;
      held.pending.add(ticket);
      folders.set(folder, held);
      return ticket;
    },
    lands: (ticket, folder) => {
      const held = folders.get(folder);
      if (held === undefined || !held.pending.has(ticket) || ticket < held.drawn) return false;
      held.drawn = ticket;
      return true;
    },
    done: (ticket, folder) => {
      const held = folders.get(folder);
      held?.pending.delete(ticket);
      if (held?.pending.size === 0) folders.delete(folder);
    },
  };
};

/** **A land is not news** (task row 112): the daemon's answer to a move already drawn from what the folder kept
 *  (`move.ts`, `asked`) keeps the attachment but rebuilds the room from its tail, so a key read off the room moves
 *  with nothing having happened — the move that drew it asked already. `news`: the key moved within one room, or the
 *  attachment is new; a key that such a land moved is taken as the new baseline, unasked. `forget`: ask on the next
 *  pass whatever it holds — an answer that never came. A move puts a new `attached` (`move.ts`), and only a move. */
export const landedKeys = (): { readonly news: (st: { readonly attached_seq: number; readonly attached: object }, key: string) => boolean; readonly forget: () => void } => {
  const none: { readonly seq: number; readonly attached: object | null; readonly key: string } = { seq: -1, attached: null, key: '' };
  let seen = none;
  return {
    news: (st, key) => {
      const relanded = st.attached !== seen.attached && st.attached_seq === seen.seq;
      const news = !relanded && key !== seen.key;
      seen = { seq: st.attached_seq, attached: st.attached, key };
      return news;
    },
    forget: () => {
      seen = none;
    },
  };
};

/** **Where an answer lands, decided when it was asked**: `put` draws it while its attachment is still on screen
 *  (true), puts it in the cache of the project it was asked for once that project is left, and drops it once a
 *  newer attachment of the same folder has asked again. `here`: that attachment is still the one on screen.
 *  `folder` is what `newestWins` orders it within. */
export type Asked<X> = {
  readonly folder: string;
  readonly here: () => boolean;
  readonly put: (f: (x: X) => X) => boolean;
  /** A retained tab's generation, checked before ordering, caching or reporting an answer. */
  readonly valid?: () => boolean;
  /** Completed, validated reads only. Pending calls still belong to `sharedCalls`. */
  readonly kept?: Map<string, unknown>;
  /** Release external references when this retained generation expires; returns an unsubscribe function. */
  readonly onInvalidate?: (release: () => void) => () => void;
  readonly failed?: (message: string) => void;
};

/** The existing answer router, with one held value per tab. `X` can be `HeldTab<Frame, Data, Local>`: restoring a
 *  tab hands back the whole value synchronously, without reading the client. Call `sync` after state changes,
 *  including while hidden, so an invalidation cannot be undone by returning to the old keys. */
export const retainedTabs = <X>(o: {
  readonly seq: () => number;
  readonly key: (tab: string) => TabKey | null;
  readonly visible: () => string | null;
  readonly initial: (tab: string) => X;
  readonly draw: (tab: string, value: X) => void;
  readonly failed: (tab: string, message: string) => void;
}): {
  readonly held: (tab: string) => X | undefined;
  readonly keep: (tab: string, value: X) => void;
  readonly asked: (tab: string) => Asked<X>;
  readonly invalidate: (tab: string) => void;
  readonly sync: () => void;
  readonly counts: () => { readonly entries: number; readonly answers: number; readonly drawn: number };
} => {
  type Entry = { readonly seq: number; readonly generation: number; readonly key: TabKey; readonly kept: Map<string, unknown>; readonly cleanup: Set<() => void>; held: { value: X } | null };
  const tabs = new Map<string, Entry>();
  let generation = 0;
  let drawn: { readonly entry: Entry; readonly value: X } | null = null;
  const invalidate = (tab: string): void => {
    const entry = tabs.get(tab);
    if (entry === undefined) return;
    tabs.delete(tab);
    entry.kept.clear();
    entry.held = null;
    if (drawn?.entry === entry) drawn = null;
    const cleanup = [...entry.cleanup];
    entry.cleanup.clear();
    for (const release of cleanup) release();
  };
  const valid = (tab: string, entry: Entry): boolean => {
    if (tabs.get(tab) !== entry) return false;
    const key = o.key(tab);
    const current = entry.seq === o.seq() && key !== null && sameFields(entry.key, key);
    if (!current) invalidate(tab);
    return current;
  };
  const entryAt = (tab: string): Entry => {
    const held = tabs.get(tab);
    if (held !== undefined && valid(tab, held)) return held;
    const key = o.key(tab);
    if (tab === '' || key === null || !usableKey(key) || !Number.isSafeInteger(o.seq()) || o.seq() < 0) throw new Error('invalid retained tab identity');
    const entry = { seq: o.seq(), generation: generation += 1, key: { ...key }, kept: new Map<string, unknown>(), cleanup: new Set<() => void>(), held: { value: o.initial(tab) } };
    tabs.set(tab, entry);
    return entry;
  };
  const show = (tab: string, entry: Entry): boolean => {
    if (o.visible() !== tab || entry.held === null) return false;
    const { value } = entry.held;
    if (drawn?.entry !== entry || drawn.value !== value) {
      drawn = { entry, value };
      o.draw(tab, value);
    }
    return true;
  };
  return {
    invalidate,
    counts: () => ({ entries: tabs.size, answers: [...tabs.values()].reduce((n, entry) => n + entry.kept.size, 0), drawn: drawn === null ? 0 : 1 }),
    held: (tab) => {
      const entry = tabs.get(tab);
      return entry !== undefined && valid(tab, entry) ? entry.held?.value : undefined;
    },
    keep: (tab, value) => {
      const entry = entryAt(tab);
      entry.held = { value };
      show(tab, entry);
    },
    asked: (tab) => {
      const entry = entryAt(tab);
      const current = (): boolean => valid(tab, entry);
      return {
        folder: JSON.stringify([entry.seq, tab, entry.generation]),
        here: () => current() && o.visible() === tab,
        valid: current,
        kept: entry.kept,
        onInvalidate: (release) => {
          if (current()) entry.cleanup.add(release);
          else release();
          return () => { entry.cleanup.delete(release); };
        },
        failed: (message) => { if (current()) o.failed(tab, message); },
        put: (f) => {
          if (!current() || entry.held === null) return false;
          entry.held.value = f(entry.held.value);
          return show(tab, entry);
        },
      };
    },
    sync: () => {
      for (const [tab, entry] of tabs) valid(tab, entry);
      const tab = o.visible();
      if (tab === null) drawn = null;
      else if (o.key(tab) !== null) show(tab, entryAt(tab));
      else {
        drawn = null;
        o.draw(tab, o.initial(tab));
      }
    },
  };
};

const usableDimension = (size: number): boolean => Number.isSafeInteger(size) && size > 0;
const usableKey = (key: TabKey): boolean =>
  key.subject.trim() !== '' && usableDimension(key.cols) && usableDimension(key.rows)
  && (typeof key.revision === 'string' || Number.isFinite(key.revision)) && THEMES.includes(key.theme);

/** What a fetch reads to route its answer: the session's own `asked` where it has one (`effects.ts`), else the
 *  one attachment it was asked under, whose answer is dropped once the session has moved on. */
export type Routed<X> = {
  readonly state: () => { readonly attached_seq: number };
  readonly setExtra: (f: (x: X) => X) => void;
  readonly asked?: (subject?: string) => Asked<X>;
};

/** Connect retained subject data to the session's existing attachment/project answer route. Only the subject's
 *  field is restored, so a hidden completion cannot overwrite the visible subject or unrelated extras. */
export const retainedReads = <X extends object>(o: Pick<Parameters<typeof retainedTabs<X>>[0], 'seq' | 'key' | 'initial'> & {
  readonly asked: () => Asked<X>;
  readonly field: (subject: string) => keyof X;
  readonly extra: () => X;
  readonly showing: (subject: string) => boolean;
  readonly failed: (message: string) => void;
}): { readonly asked: (subject?: string) => Asked<X>; readonly sync: () => void; readonly invalidate: (subject: string) => void; readonly counts: ReturnType<typeof retainedTabs<X>>['counts'] } => {
  const tabs = retainedTabs<X>({ ...o, visible: () => null, draw: () => undefined, failed: (_, message) => { o.failed(message); } });
  return {
    sync: tabs.sync,
    invalidate: tabs.invalidate,
    counts: tabs.counts,
    asked: (subject) => {
      const to = o.asked();
      if (subject === undefined) return to;
      const previous = tabs.held(subject);
      const retained = tabs.asked(subject);
      const field = o.field(subject);
      const showing = (): boolean => to.here() && o.showing(subject);
      const restore = (): boolean => {
        const held = tabs.held(subject);
        return held !== undefined && (o.extra()[field] === held[field] || to.put((x) => ({ ...x, [field]: held[field] })));
      };
      if (showing() && previous !== undefined) restore();
      return {
        ...retained,
        here: showing,
        // A left project's answer still follows the existing project-cache route.
        valid: () => {
          const current = retained.valid?.() === true;
          return !to.here() || current;
        },
        put: (f) => {
          if (!to.here()) return to.put(f);
          retained.put(f);
          return showing() && restore();
        },
      };
    },
  };
};

/** **One whole read, asked and routed**: ticketed in `order`, shaped by `schema`, and put where `askedFrom` says.
 *  `put` writes the value into an extra. The value, once it is drawn on screen; null when it was refused, outrun by
 *  a newer ask, or only cached. */
export const routedRead = async <X, T>(d: Routed<X> & { readonly client: Pick<Client, 'call'> }, order: ReturnType<typeof newestWins>, read: { readonly method: string; readonly params?: unknown; readonly subject?: string; readonly schema: z.ZodType<T>; /** A retained answer may already have derived data held by its subject. */ readonly put: (x: X, v: T, reused: boolean) => X }): Promise<T | null> => {
  const { method, schema, put } = read;
  const to = askedFrom(d, read.subject);
  const ticket = order.ask(to.folder);
  let kept = to.kept;
  const unsubscribe = to.onInvalidate?.(() => {
    kept = undefined;
    // A left project's pending answer still owns its ordering until it settles in that project's cache.
    if (to.valid?.() === false) order.done(ticket, to.folder);
  });
  const key = JSON.stringify([method, read.params ?? null]);
  const land = (value: unknown, reused = false): T | null => {
    if (to.valid?.() === false || !order.lands(ticket, to.folder)) return null;
    const shaped = schema.safeParse(value);
    if (!shaped.success) {
      kept?.delete(key);
      to.failed?.(`${method}: unexpected shape`);
      return null;
    }
    kept?.set(key, shaped.data);
    return to.put((x) => put(x, shaped.data, reused)) ? shaped.data : null;
  };
  const refused = (message: string): null => {
    if (to.valid?.() !== false && order.lands(ticket, to.folder)) to.failed?.(message);
    return null;
  };
  try {
    if (kept?.has(key) === true) return land(kept.get(key), true);
    return await d.client.call(method, read.params).then((r) => r.ok ? land(r.value) : refused(r.error), (error: unknown) => {
      if (to.failed === undefined) throw error;
      return refused(error instanceof Error ? error.message : String(error));
    });
  } finally {
    kept = undefined;
    unsubscribe?.();
    order.done(ticket, to.folder);
  }
};

export const askedFrom = <X>(d: Routed<X>, subject?: string): Asked<X> => {
  if (d.asked !== undefined) return d.asked(subject);
  const seq = d.state().attached_seq;
  const here = (): boolean => d.state().attached_seq === seq;
  return {
    folder: '',
    here,
    put: (f) => {
      if (!here()) return false;
      d.setExtra(f);
      return true;
    },
  };
};
