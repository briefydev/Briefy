// This repo's pull requests, for the board beside the Briefy tab (the owner, 2026-09-24). The PR watch keeps them in
// the daemon and says each change as its task's alert (`sayPr` → `task.alert`). The tree's `prNews` counter also
// hears a task reaching done or merged, where a PR can open or close. The list is asked once per change and
// attachment, without scanning tasks or following ordinary worker speech.
import { prsResult } from '../core/rpc.js';
import type { EffectDeps } from './diff-files.js';
import { askedFrom, landedKeys, newestWins, routedRead } from './attached-reads.js';
import type { Extra } from '../ui/live.js';
import type { Tree } from '../ui/tree.js';
import { BOARD_PANE, type Cockpit } from '../ui/cockpit-tree.js';
import type { Ui } from '../ui/keymap.js';

type Holds = Pick<Extra, 'prs'>;
type Reads = {
  readonly attached_seq: number;
  readonly attached: object;
  readonly tree: Tree;
  readonly ui?: { readonly cockpit: Cockpit; readonly screen: Ui['screen'] };
};
type Deps<X extends Holds> = EffectDeps<Reads, X>;

/** A background PR failure belongs to the board, not an unrelated command or the initial conversation. */
const inspecting = ({ ui }: Reads): boolean => ui === undefined
  || ui.screen === null && ui.cockpit.front && (ui.cockpit.briefy.focused === BOARD_PANE || ui.cockpit.briefy.boardTab !== undefined);

/** What the list is keyed on: the attachment and the PR news already heard by its tree, O(1) per pass. */
const keyOf = (s: { readonly attached_seq: number; readonly tree: Tree }): string =>
  `${String(s.attached_seq)}:${String(s.tree.prNews)}`;

/** Asked when the key moves, and only then: a daemon that cannot answer (one older than the board) is asked again
 *  on the next change rather than on every pass, and a land's rebuilt board is no change (`landedKeys`). An answer
 *  for a project the session has since left goes into that project's cache, never onto the screen, and one older
 *  than what its project already holds is dropped. */
export const prsEffect = <X extends Holds>(d: Deps<X>): (() => void) => {
  const askedFor = landedKeys();
  const order = newestWins();
  let pending: { readonly seq: number; readonly message: string } | null = null;
  return () => {
    const st = d.state();
    if (pending !== null && pending.seq !== st.attached_seq) pending = null;
    if (pending !== null && inspecting(st)) {
      const { message } = pending;
      pending = null;
      // A resize or theme change may have replaced the retained generation since this failure arrived.
      askedFrom(d, 'prs').failed?.(message);
    }
    if (!askedFor.news(st, keyOf(st))) return;
    const to = askedFrom(d, 'prs');
    const asked = () => ({ ...to, failed: (message: string) => {
      if (!inspecting(d.state())) pending = { seq: st.attached_seq, message };
      else to.failed?.(message);
    } });
    void routedRead({ ...d, asked }, order, { method: 'prs.list', subject: 'prs', schema: prsResult, put: (x, prs) => ({ ...x, prs }) }).then((v) => {
      if (v !== null) {
        pending = null;
        d.changed();
      }
    });
  };
};
