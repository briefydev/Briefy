// What the bottom bar and the usage card read of the ledger, asked again only when something that moves it has: the last 24
// hours' money on each attachment, and this chat's own calls while their page is open.
import { chatUsageResult, statusResult } from '../core/rpc.js';
import type { EffectDeps } from './diff-files.js';
import { newestWins, routedRead } from './attached-reads.js';
import type { Extra } from '../ui/live.js';
import type { Tree } from '../ui/tree.js';
import type { Ui } from '../ui/keymap.js';
import type { Screen } from '../ui/state.js';

type Seen = { readonly attached_seq: number; readonly screen: Pick<Screen, 'tokens' | 'settings'>; readonly tree: Pick<Tree, 'spend'>; readonly ui: Pick<Ui, 'usage'> };

/** Runs `read` each time what `watched` names has changed; an empty list is nothing to read. */
const onMove = (watched: () => readonly unknown[], read: () => void): (() => void) => {
  let asked: readonly unknown[] = [];
  return () => {
    const now = watched(), same = now.length === asked.length && now.every((x, i) => x === asked[i]);
    asked = now;
    if (!same && now.length > 0) read();
  };
};

/** Asks `method`, and draws what it answered. `params` is read as it asks. */
const reader = <X, T>(d: EffectDeps<Seen, X>, read: Pick<Parameters<typeof routedRead<X, T>>[2], 'method' | 'schema' | 'put'>, params?: () => unknown): (() => void) => {
  const order = newestWins();
  return () => {
    void routedRead(d, order, params === undefined ? read : { ...read, params: params() }).then((v) => {
      if (v !== null) d.changed();
    });
  };
};

/** Plan work bills nothing, so it asks nothing. */
const dayEffect = <X extends Pick<Extra, 'day'>>(d: EffectDeps<Seen, X>): (() => void) => {
  let opened = 0, wasOpen = false;
  return onMove(() => {
    const st = d.state(), open = (st.ui.usage ?? null) !== null;
    // The card's opening asks too, for the money that has aged out of the day.
    if (open && !wasOpen) opened += 1;
    wasOpen = open;
    return [st.attached_seq, st.screen.tokens, Object.values(st.tree.spend).reduce((n, s) => n + s.costUsd, 0), st.screen.settings, opened];
  }, reader(d, { method: 'status', schema: statusResult, put: (x, s) => ({ ...x, day: s.day ?? null }) }));
};

const chatEffect = <X extends Pick<Extra, 'chat'>>(d: EffectDeps<Seen, X>): (() => void) =>
  onMove(() => {
    const st = d.state();
    if (st.ui.usage?.page !== 'chat') return [];
    // Every call is counted when it is asked for, and not again at each turn.
    return st.ui.usage.all === true ? [st.attached_seq, 'all'] : [st.attached_seq, st.screen.tokens];
  }, reader(d, { method: 'chat.usage', schema: chatUsageResult, put: (x, chat) => ({ ...x, chat }) }, () => (d.state().ui.usage?.all === true ? { all: true } : {})));

export const usageEffect = <X extends Pick<Extra, 'day' | 'chat'>>(d: EffectDeps<Seen, X>): (() => void) => {
  const day = dayEffect(d), chat = chatEffect(d);
  return () => { day(); chat(); };
};
