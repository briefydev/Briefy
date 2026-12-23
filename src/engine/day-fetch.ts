// The last 24 hours' money, for the bottom bar and the usage card: read from `status` on each attachment and as the card
// opens, and again where a turn ends or a worker is billed. Plan work bills nothing, so it asks nothing.
import { statusResult } from '../core/rpc.js';
import type { EffectDeps } from './diff-files.js';
import { newestWins, routedRead } from './attached-reads.js';
import type { Extra } from '../ui/live.js';
import type { Tree } from '../ui/tree.js';
import type { Ui } from '../ui/keymap.js';
import type { Screen } from '../ui/state.js';

type Seen = { readonly attached_seq: number; readonly screen: Pick<Screen, 'tokens' | 'settings'>; readonly tree: Pick<Tree, 'spend'>; readonly ui: Pick<Ui, 'usage'> };

export const dayEffect = <X extends Pick<Extra, 'day'>>(d: EffectDeps<Seen, X>): (() => void) => {
  let asked: readonly unknown[] = [], wasOpen = false;
  const order = newestWins();
  return () => {
    const st = d.state();
    // What moves the sum or its ceiling: another project, a turn's end, a worker's bill, a setting. The card's opening
    // asks too, for the money that has aged out of the day.
    const billed = Object.values(st.tree.spend).reduce((n, s) => n + s.costUsd, 0);
    const now = [st.attached_seq, st.screen.tokens, billed, st.screen.settings], open = (st.ui.usage ?? null) !== null;
    const same = now.length === asked.length && now.every((x, i) => x === asked[i]) && (wasOpen || !open);
    asked = now;
    wasOpen = open;
    if (same) return;
    void routedRead(d, order, { method: 'status', schema: statusResult, put: (x, s) => ({ ...x, day: s.day ?? null }) }).then((v) => {
      if (v !== null) d.changed();
    });
  };
};
