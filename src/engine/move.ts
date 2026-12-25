// What a switch must do, in order (plan.md 31.11): clear the address and the keys and **both panes** — no
// pane may outlive its project, not even for one frame, which is why the wrapped conversation is dropped too
// (`session.ts moved`); replace the crew, the tab set and the cards; re-read the branch; re-scope search and the
// spend; and refetch the file list, keyed on the attach count and not on content (25.23 #36). The tab set and the
// selection it replaces are **the project's own** (`attach.ts Place`): the project you left keeps them, and
// the one you come back to opens as you left it, its rooms' tabs and all (the owner, 2026-10-01).
//
// What it must *not* do: clear the composer's text — a half-typed line is not the project's property, so it
// is kept per repo — or move the layout. The rail and the pane's widths are **yours**: they describe your
// terminal and not the repo (31.1a), and a layout that jumps under you on a switch is worse than a wrong one.
//
// Nor drop the `+` box on a reconnect to the same folder: the words half typed into it are yours (the review).
//
// Nor open the picker. Whether it is open is this client's, like the layout: `initialUi` opened the first-run
// picker again on every re-attach while no front had been chosen — the empty folder born a repo, `/repo`, a
// daemon restart — under whatever card had just arrived, where it was drawn nowhere and took every letter
// (the owner's "hanging UI", 2026-09-16). It opens at most once per boot; a switch keeps it as you left it.
//
// The room it moves to is either the daemon's fresh answer (`reattach`) or the one kept when it was left
// (`restore`, S17): the same move either way, so the two can never disagree about what a switch clears.
import { cacheOf, leftPlace, placeUi, sizedAt, type Attachment, type Place, type Room } from './attach.js';
import { settingsUi } from './settings-fetch.js';
import type { ClientProps, Session, State } from './session.js';
import { initialUi } from '../ui/derive.js';
import { emptyEditor } from '../ui/editor.js';
import { emptyExtra, hereRepo, type Extra } from '../ui/live.js';
import type { Ui } from '../ui/keymap.js';
import { mouseEnabled } from '../ui/mouse.js';
import { openedWatched } from '../ui/screens/live-worker.js';
import { carriedFrom } from '../ui/card-queue.js';
import { initial, reduceClient } from '../ui/state.js';
import { emptyTranscript } from '../ui/transcript.js';
import { restoreTree } from '../ui/tree.js';
import type { FrameInput } from '../ui/screens/frame.js';

/** What a land keeps of what was drawn (task row 112). **Never an empty pane between a move and its answers**: the
 *  folder on screen keeps what it drew — a reconnect lands on it, and the pane you pinned stays pinned — and another
 *  folder draws what it kept, until each fresh answer lands over it. */
type Kept = { readonly ui: Partial<Ui>; readonly extra: Extra; readonly repo: readonly string[] };
const stayed = (st: State, frame: FrameInput): Kept => ({
  ui: { newTask: st.ui.newTask, marks: st.ui.marks, diffFolds: st.ui.diffFolds, diffPin: st.ui.diffPin, ...(st.ui.rulesFresh === undefined ? {} : { rulesFresh: st.ui.rulesFresh }) },
  extra: { ...emptyExtra, ...cacheOf(st.extra, st, frame), repos: st.extra.repos, screens: st.extra.screens, preview: st.extra.preview, previewFailed: st.extra.previewFailed },
  repo: st.repo,
});
const arrived = (st: State, folder: string, place: Place | undefined): Kept => {
  const settings = place?.cache.settings ?? null;
  return {
    ui: settings === null ? {} : settingsUi(settings),
    extra: { ...emptyExtra, ...place?.cache, repos: st.extra.repos.some((r) => r.repo === folder) ? st.extra.repos : [...st.extra.repos, ...hereRepo(folder)] },
    repo: place?.repo ?? [],
  };
};

/** **The settings dialog's "This window" switches hold until the window closes** (2026-12-12): a move to another
 *  project or a reconnect rebuilt them, and a window set still moved again. */
const windowSwitches = (ui: Ui): Partial<Ui> => ({ motion: ui.motion, details: ui.details, mouse: ui.mouse, ...(ui.wheelRows === undefined ? {} : { wheelRows: ui.wheelRows }), ...(ui.wheelBoost === undefined ? {} : { wheelBoost: ui.wheelBoost }) });

/** **Whether the picker is open after a move**: in a folder with no chat model it opens, as at the launch (`derive.ts
 *  initialUi`). A reconnect to the folder on screen keeps it as you left it, and a room drawn from memory waits for the
 *  daemon's list — the one here is the folder being left's. The dry
 *  run has no model to pick. */
const pickerAt = (was: Ui, fresh: Ui, o: { readonly same: boolean; readonly answered: boolean; readonly drawn: boolean }): Pick<Ui, 'picking' | 'pick' | 'pickFor'> => {
  if (o.drawn || was.tour !== null) return { picking: false, pick: -1, pickFor: 0 };
  const { picking, pick, pickFor } = o.same && (was.picking || !o.answered) ? was : fresh;
  return { picking, pick, pickFor };
};

/** A session's two moves, over its state: `get` reads it, `put` is the state the move lands. */
export const movesOf = (props: ClientProps, get: () => State, put: (next: State) => void, frame: () => FrameInput): Pick<Session, 'reattach' | 'restore'> => {
  /** `asked`: the daemon's answer to a move already drawn from what the folder kept (`switch.ts`). On the folder on
   *  screen it is the same attachment, so nothing asks again; a reconnect, unasked, is a new one and asks once. */
  const moveTo = (room: Room, o: { readonly fronts: Attachment['fronts']; readonly sizes: Attachment['sizes']; readonly asked?: boolean; readonly drawn?: true }): void => {
    const st = get();
    const places = { ...st.places, [st.attached.folder]: leftPlace(st, frame()) };
    const ui = initialUi({ profile: room.profile, fronts: o.fronts, mouse: props.caps.mouse && mouseEnabled(process.env), shadow: room.shadow, leave: st.ui.leave });
    const { folder } = room.attached;
    const same = folder === st.attached.folder;
    const place = places[folder];
    // The dry run rides a switch (task row 54): the move into its repo is a switch, and the way home has to survive it.
    const { cockpitAt, tour } = st.ui;
    const picker = pickerAt(st.ui, ui, { same, answered: o.asked === true, drawn: o.drawn === true });
    const kept = same ? stayed(st, frame()) : arrived(st, folder, place);
    const fresh = same && o.asked !== true;
    const extra = fresh ? { ...kept.extra, diff: null, boardReads: {} } : kept.extra;
    put({ ...st, attached_seq: o.asked === true && same ? st.attached_seq : st.attached_seq + 1, attached: room.attached, places, screen: room.screen, tree: room.tree, watched: room.watched, editor: place?.editor ?? emptyEditor(), aside: null, transcript: emptyTranscript(), ui: { ...ui, cockpitAt: sizedAt(cockpitAt, o.sizes), ...placeUi(ui.cockpit, place, o.sizes, room.tree), ...picker, tour, ...kept.ui, ...windowSwitches(st.ui) }, extra: { ...extra, fronts: o.fronts, day: st.extra.day ?? null }, review: null, repo: kept.repo, paged: null });
  };
  return {
    reattach: (a, o = {}) => {
      const attached = { repo: a.repo, folder: a.folder ?? a.repo, candidate: a.candidate, adapters: a.adapters, terminals: a.terminals ?? [] };
      moveTo({ attached, screen: { ...initial(a.candidate, a.asks), folder: attached.folder, relay: a.relay ?? false, phone: a.phone ?? false, browser: a.browser ?? null }, tree: restoreTree(a.board), watched: openedWatched(a.ready), profile: a.profile, shadow: a.shadow }, { fronts: a.fronts, sizes: a.sizes, ...(o.asked === undefined ? {} : { asked: o.asked }) });
    },
    // Every repo's cards are heard wherever this window stands, so the ones open now are the truth of what is open.
    restore: (folder) => {
      const st = get();
      const room = st.places[folder]?.room;
      if (room === undefined) return false;
      const questions = [...room.screen.questions.filter((q) => q.repo === undefined), ...carriedFrom(st.screen)];
      moveTo({ ...room, screen: reduceClient(room.screen, { type: 'local.restore', questions }) }, { fronts: st.extra.fronts, sizes: undefined, drawn: true });
      return true;
    },
  };
};
