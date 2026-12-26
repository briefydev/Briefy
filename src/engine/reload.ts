// The client's own update card and the local state carried into its replacement. Daemon work stays put.
import { fields } from '../core/json.js';
import { CLIENT } from '../core/budgets.js';
import { openCards } from '../ui/card-queue.js';
import { topModal } from '../ui/modal-stack.js';
import { z } from 'zod';
import { cockpitSizes } from '../core/rpc.js';
import { emptyEditor } from '../ui/editor.js';
import { closePending } from '../ui/cockpit-tree.js';
import { draftOf } from '../ui/new-form.js';
import { yourDraft } from './card-line.js';
import { pickForReload, reloadPick } from './reload-form.js';
import { nowOf, type Session, type State } from './session.js';
import { keptLine, leftAfterAll } from '../ui/waiting.js';
import { answeredHere } from './local-card.js';

export const OLDER = 'Briefy updated — press 1 to reload';
const UPDATE_CARD = '@briefy/client-update';
const pane = z.object({ subject: z.string().nullable(), back: z.number(), unseen: z.number().optional(), left: z.number().optional() }).transform(({ subject, back, unseen, left }) => ({ subject, back, ...(unseen === undefined ? {} : { unseen }), ...(left === undefined ? {} : { left }) }));
const tab = z.object({ id: z.string(), tree: cockpitSizes.shape.tree.unwrap(), panes: z.record(z.string(), pane), focused: z.string(), zoomed: z.string().nullable(), label: z.string().optional(), pending: z.boolean().optional() }).transform(({ label, pending, ...rest }) => ({ ...rest, ...(label === undefined ? {} : { label }), ...(pending === undefined ? {} : { pending }) }));
const cockpit = z.object({ tabs: z.array(tab), at: z.number(), briefy: tab, front: z.boolean(), collapsed: z.boolean(), mode: z.enum(['keys', 'copy', 'resize']), dockCollapsed: z.boolean(), dockZoomed: z.boolean() });
const draft = z.object({ text: z.string(), cursor: z.number(), anchor: z.number().nullable(), pastes: z.record(z.string(), z.string()), stashed: z.string().nullable() });
/** `autoFor`: the daemon build a reload taken by itself was for (`reconnect.ts`), so the client it starts never takes it again. */
export const reloadState = z.object({ version: z.literal(1), folder: z.string(), draft, selected: z.string().nullable(), cockpit, edges: z.object({ width: z.number(), repos: z.number(), workers: z.number(), dock: z.number(), diff: z.number().nullable() }), newTask: z.string().nullable(), newDraft: draft.optional(), newPick: reloadPick.optional(), queue: z.array(keptLine), autoFor: z.string().optional() });
export type ReloadState = z.infer<typeof reloadState>;

/** The local card shares the ordinary card stack, focus, arrows, click and answer paths. No daemon question. */
export const updateCard = (s: Session, problem?: string): void => {
  const questions = openCards(s.state().screen).filter((q) => q.questionId !== UPDATE_CARD);
  s.dispatch({ type: 'local.restore', questions: [...questions, { questionId: UPDATE_CARD, text: problem ?? OLDER, options: ['R'] }] });
};

/** Only local view/draft data; daemon sessions and running work are fetched again through the normal attach. */
const keepClient = (st: State, autoFor?: string): ReloadState => reloadState.parse({ version: 1, folder: st.attached.folder, draft: yourDraft(st), selected: st.ui.selected, cockpit: st.ui.cockpit, edges: st.ui.cockpitAt, newTask: st.ui.newTask, ...(st.ui.newTask === null ? {} : { newDraft: draftOf(st.ui), newPick: pickForReload(st.ui.newPick) }), queue: st.extra.queue, ...(autoFor === undefined ? {} : { autoFor }) });
/** The daemon build this client was started for by a reload taken by itself, if it was. */
let startedFor: string | null = null;
const reloadedFor = (): string | null => startedFor;
export const restoreClient = (s: Session, kept: ReloadState): void => {
  startedFor = kept.autoFor ?? null;
  // Set, not typed: a draft carried over warms no agent. Beside a secret card that is up by now, never in its line.
  const { aside } = s.state(), editor = { ...emptyEditor(), ...kept.draft };
  s.set(aside === null ? { editor } : { aside: { ...aside, draft: editor } });
  // A tab waiting for its task's number is gone with the call that would have named it.
  s.patch({ selected: kept.selected, cockpit: closePending(kept.cockpit), cockpitAt: { ...s.state().ui.cockpitAt, ...kept.edges }, newTask: kept.newTask, lastEnter: nowOf(s.props), ...(kept.newDraft === undefined ? {} : { newDraft: { ...emptyEditor(), ...kept.newDraft } }), ...(kept.newPick === undefined ? {} : { newPick: kept.newPick }) });
  // The daemon went on while this window was replaced, and may have put one of the lines into the answer.
  s.setExtra((x) => ({ ...x, queue: leftAfterAll(kept.queue, s.props.tail) }));
};

export type ReloadHooks = { readonly resume?: ReloadState; readonly reloadProblem?: string; readonly reload?: (kept: ReloadState) => void };

/** Both key and pointer answers go through the same local action, never question.answer on the daemon. */
export const reloadCall = (s: Session, remote: (method: string, params?: unknown, said?: string) => void, finish: () => void): typeof remote => {
  let reloading = false;
  return (method, params, said) => {
    // This window's other cards of its own (`local-card.ts`) are answered here too, never by the daemon.
    if (method === 'question.answer' && answeredHere(s, params)) return;
    if (method !== 'question.answer' || fields(params)['questionId'] !== UPDATE_CARD) { remote(method, params, said); return; }
    if (reloading) return;
    reloading = takeUpdate(s, finish);
  };
};

/** **The update taken**: this client replaced by one on the daemon's code, the draft and the view carried over (R and
 *  the card's answer, and `reconnect.ts` by itself at a quiet moment, for `autoFor`'s build). False where it cannot. */
export const takeUpdate = (s: Session, finish: () => void, autoFor?: string): boolean => {
  if (s.props.reload === undefined) { updateCard(s, 'Reload is unavailable here — close this window and run Briefy again.'); return false; }
  s.props.reload(keepClient(s.state(), autoFor));
  s.props.client.close();
  finish();
  return true;
};

/** A dialog of your own open over the panes — settings, a picker, a menu: a reload would close it under you. A card is
 *  the daemon's and comes back with it, so it holds nothing up. */
const ownDialog = (s: Session): boolean => {
  const st = s.state();
  return topModal({ ui: st.ui, question: null, popup: s.derived().popup, fronts: st.extra.fronts }) !== null;
};

/** **The update taken by itself** (the owner, 2026-10-23: a window on older code than its daemon dropped the live lines
 *  of four event kinds for two and a half hours, until R). Armed with the daemon's build where the window is older: once
 *  nothing has been typed for `CLIENT.reloadQuietMs` and no dialog of yours is open, `reload` takes it as R would — the
 *  draft and the view carried over, as web apps take a deploy at idle. Never twice for one build: a client started by
 *  it shows the card. `everyMs` is for a test. */
export const quietUpdate = (s: Session, o: { readonly reload?: (build: string) => void; readonly quietFor?: () => number; readonly everyMs?: number }): { readonly arm: (build: string) => void; readonly stop: () => void } => {
  let taking: NodeJS.Timeout | null = null;
  const stop = (): void => {
    if (taking !== null) clearInterval(taking);
    taking = null;
  };
  return {
    arm: (build) => {
      const { reload, quietFor } = o;
      if (reload === undefined || quietFor === undefined || reloadedFor() === build || taking !== null) return;
      taking = setInterval(() => {
        if (quietFor() < CLIENT.reloadQuietMs || ownDialog(s)) return;
        stop();
        reload(build);
      }, o.everyMs ?? CLIENT.probeMs);
      taking.unref();
    },
    stop,
  };
};
