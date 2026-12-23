// The last 24 hours' money for the usage card: read from `status` as the card opens, and again while it is open each time
// a turn or a worker's usage is booked. Closed, nothing asks.
import { statusResult } from '../core/rpc.js';
import type { EffectDeps } from './diff-files.js';
import { newestWins, routedRead } from './attached-reads.js';
import type { Extra } from '../ui/live.js';
import type { Tree } from '../ui/tree.js';
import type { Ui } from '../ui/keymap.js';
import type { Screen } from '../ui/state.js';

type Seen = { readonly attached_seq: number; readonly screen: Pick<Screen, 'tokens' | 'settings'>; readonly tree: Pick<Tree, 'spend'>; readonly ui: Pick<Ui, 'usage'> };

export const dayEffect = <X extends Pick<Extra, 'day'>>(d: EffectDeps<Seen, X>): (() => void) => {
  let asked: readonly unknown[] = [];
  const order = newestWins();
  return () => {
    const st = d.state();
    // What moves the sum or its ceiling: another project, a turn's end, a worker's usage, a setting.
    const now = (st.ui.usage ?? null) === null ? [] : [st.attached_seq, st.screen.tokens, st.tree.spend, st.screen.settings];
    const same = now.length === asked.length && now.every((x, i) => x === asked[i]);
    asked = now;
    if (same || now.length === 0) return;
    void routedRead(d, order, { method: 'status', schema: statusResult, put: (x, s) => ({ ...x, day: s.day ?? null }) }).then((v) => {
      if (v !== null) d.changed();
    });
  };
};
