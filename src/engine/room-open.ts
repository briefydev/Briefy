// Going into a CLI you drive once the daemon has opened it — `/drive <cli>` in the composer, or `+`'s form on a CLI (the
// owner, 2026-10-01; task row 64) — as one step, so the two ways in cannot come to differ. It opens in a tab of its
// own, which wears its CLI's mark: `✳ #57`. It stays with its project: an answer that lands after you moved takes no
// keys here. The CLI you were in is left the `^Q` way. The keys are its own at once and the chat folds, so it has the
// height — one with no login to use too, where Briefy also says how to sign in (2026-10-05). The form also opens
// here, on the CLIs the daemon's own checks said one opens on. A CLI with no login of yours signs in first, as part of
// opening, never in the room (sign in on the fly, `room-sign-in.ts`).
import { roomClisResult, roomOpened, roomWaits, type RoomClis, type RoomPick, type RoomWaits } from '../core/rpc.js';
import type { Result } from '../core/result.js';
import { ctrlOf } from '../ui/keys.js';
import { LEAVE } from '../ui/keymap-config.js';
import { dropTab, newTab, panesIn, selectedIn, selectTab, tabOf } from '../ui/cockpit-tree.js';
import { openDiff } from '../ui/derive.js';
import { holdingKeys } from '../ui/breakpoint.js';
import { closeTaskTabs } from '../ui/tab-strip.js';
import { markedTab } from '../ui/agent-tabs.js';
import { closedRoom, lastWorkerOf, openRoom, signedOutRoom, type Tree } from '../ui/tree.js';
import { firstWho, nameOf, TASK, whySigning, type NewPick, type OpenAgent } from '../ui/new-form.js';
import { keyLanded, startOn } from '../ui/capsule.js';
import type { FrontListResult } from '../core/rpc.js';
import { remembered } from '../ui/editor.js';
import { updateDraft } from './secret-line.js';
import type { Session } from './session.js';
import type { Stamped } from '../core/events.js';
import { openReading } from './command-read.js';
import { runLogin, signInAsked, type LoginDeps } from './room-sign-in.js';
import { planElsewhere } from '../providers/logins.js';

/** The loop's own call (it says a refusal), its say, and a frame due — an answer lands between two keys. `login`: the
 *  terminal a CLI's own login is handed (sign in on the fly); absent, a room that waits on one is refused, saying why. */
export type RoomDeps = { readonly call: (method: string, params?: unknown) => void; readonly say: (text: string) => void; readonly changed: () => void; readonly login?: LoginDeps };

/** How a room's opening — or an agent's switch onto a CLI (task row 113) — is answered: `refused` hears why it did not
 *  open, `opened` that it did, `keyed` that its CLI's rooms run on a key none was given — the form takes it in its hidden
 *  field. */
export type Answered = { /** The daemon came back, or you moved to another project, before the answer: nothing is opened here. */ readonly moved?: () => void; /** Its login already ran for this opening: a room that still waits on one is said, never signed in twice. */ readonly signed?: true; /** Its why was on screen as you chose it (the form's row and lines): its sign-in is not asked again on a card. */ readonly asked?: true; readonly refused: (why: string) => void; readonly opened?: () => void; /** Whether you still wait on it, asked once as it opens: moved on, it takes a tab behind and none of your keys. */ readonly waiting?: () => boolean; readonly keyed?: (waits: RoomWaits) => void; readonly signing?: (waits: RoomWaits) => void };

/** A tab where you drive a CLI wears its mark beside the task (task row 64): `✳ #57`; Briefy's own stay `#59`. */
const driveLabel = (o: { readonly taskId: string; readonly mark: string }): string => (o.mark === '' ? `#${o.taskId}` : `${o.mark} #${o.taskId}`);

/** Into the CLI that opened, on a tab of its own. */
const enterRoom = (s: Session, d: RoomDeps, opened: { readonly taskId: string; readonly signIn: string; readonly mark: string }): void => {
  const { taskId, signIn } = opened;
  const st = s.state();
  const was = st.ui.attached;
  const label = driveLabel(opened);
  // The CLI you were in is left the `^Q` way — it runs on, and knows when you were last there.
  if (was !== null && was !== taskId) d.call('task.detach', { taskId: was });
  const shown = selectedIn(newTab(st.ui.cockpit, { label }), taskId);
  // Not signed in: its CLI has the keys all the same, for signing in happens in it (the owner, 2026-10-05: a room's tab
  // is its CLI, `ui/room-keys.ts`), and Briefy's how-to is said in the chat and the corner — last, so the corner shows it.
  // Words you have begun in the composer stay yours: the agent's tab is in front, and its keys are a click away.
  const typing = st.editor.text !== '';
  s.patch({ cockpit: { ...shown, dockCollapsed: !typing }, selected: taskId, attached: typing ? null : taskId, focus: typing ? 'input' : 'pty' });
  if (!typing) d.call('task.attach', { taskId });
  d.say(`${label} — ${ctrlOf(s.state().ui.leave ?? LEAVE)} talks to Briefy, it keeps running · /done checks it`);
  if (signIn !== '') d.say(signIn);
  d.changed();
};

/** The CLI that opened after you moved to another tab: a tab of its own on the strip, the one you are on left in front. */
const openBehind = (s: Session, d: RoomDeps, opened: { readonly taskId: string; readonly mark: string }): void => {
  const was = s.state().ui.cockpit, label = driveLabel(opened);
  s.patch({ cockpit: { ...selectedIn(newTab(was, { label }), opened.taskId), at: was.at, front: was.front } });
  d.say(`${label} is open, on its own tab`);
  d.changed();
};

/** Ask the daemon for a CLI to drive, and go into it when it answers — unless you moved to another project meanwhile,
 *  or the daemon came back (it waits in its own project's list then). `refused` hears why it did not open. */
export const openRoomOn = (s: Session, d: RoomDeps, pick: RoomPick & { readonly cli: string }, o: Answered): void => {
  const seq = s.state().attached_seq;
  // A client with a terminal to hand says so: the daemon answers the login a room waits on, and the client runs it.
  void s.props.client.call(pick.chat === undefined ? 'task.room' : 'room.bring', d.login === undefined ? pick : { ...pick, hands: true }).then((r) => {
    if (s.state().attached_seq !== seq) { o.moved?.(); return; }
    if (waitsIn(d, r, { s, cli: pick.cli, done: 'opened', o, again: (next) => { openRoomOn(s, d, pick, next); } })) return;
    const opened = r.ok ? roomOpened.safeParse(r.value) : null;
    if (opened?.success !== true) {
      o.refused(r.ok ? 'the CLI did not open' : r.error);
      d.changed();
      return;
    }
    landed(s, d, opened.data, o);
  });
};

/** The CLI that opened: yours at once, or on a tab behind where you moved on while it started. */
const landed = (s: Session, d: RoomDeps, opened: { readonly taskId: string; readonly signIn: string; readonly mark: string }, o: Answered): void => {
  const enter = o.waiting?.() === false ? openBehind : enterRoom;
  o.opened?.();
  enter(s, d, opened);
};

/** Why a CLI that waits on its sign-in takes nothing: the sign-in ran and it still waits, or nothing here can take the
 *  terminal for it — said as the plan's OK where that is its sign-in (task row 111), never as a login you lack. */
const stillWaiting = (waits: RoomWaits, o: { readonly signed: boolean; readonly done: string }): string => {
  const plan = waits.signIn?.plan;
  if (o.signed) return plan === undefined ? `still no ${waits.name} login on this machine — nothing ${o.done}` : `still no OK for ${waits.name} on ${plan} — nothing ${o.done}`;
  return plan === undefined ? `${whySigning(waits.name)} — sign in with it once in your own terminal` : planElsewhere(waits.name, plan);
};

/** What a login is waited on for: the CLI, the word for what Enter does there — an agent `opened`, or one `switched`
 *  onto it (task row 113) — how that is answered, and the ask made again once the login is there. */
export type Waiting = { readonly s: Session; readonly cli: string; readonly done: 'opened' | 'switched'; readonly o: Answered; readonly again: (o: Answered) => void };

/** An answer that is a login a CLI waits on, waited on (`waited`) — true where it was one: an opening's and a switch's. */
export const waitsIn = (d: RoomDeps, answer: Result<unknown, string>, w: Waiting): boolean => {
  const waits = answer.ok ? roomWaits.safeParse(answer.value) : null;
  if (waits?.success !== true) return false;
  void waited(d, w, waits.data);
  return true;
};

/** A CLI that waits on a login (sign in on the fly, 2026-10-05): its own login runs first, with one line of why, and the
 *  ask is made again once it has — never twice: a login that still is not there is said, and nothing happens. A CLI whose
 *  agents run on a key goes to the form's key field. */
const waited = async (d: RoomDeps, w: Waiting, waits: RoomWaits): Promise<void> => {
  const { o } = w;
  const signed = o.signed === true;
  if (waits.login === 'key') {
    if (o.keyed === undefined) o.refused(`${waits.name} runs on a key here — + on ${waits.name} takes it, or /drive login ${w.cli}`);
    else o.keyed(waits);
    d.changed();
    return;
  }
  if (signed || waits.signIn === undefined || d.login === undefined) {
    o.refused(stillWaiting(waits, { signed, done: w.done }));
    d.changed();
    return;
  }
  // A sign-in that takes your browser is asked first, once, where nothing on screen said why: `/drive`, or a form's Enter
  // after one you left — never begun by a bare Enter (the first-time walk, 2026-11-28: `/drive codex` opened the browser).
  if (o.asked !== true && !(await signInAsked(w.s, waits, d.login))) { o.refused(`not now — nothing ${w.done}`); d.changed(); return; }
  o.signing?.(waits);
  d.say(whySigning(waits.name, waits.signIn.plan));
  const ran = await runLogin(d.login, waits.signIn, waits.name);
  if (ran.ok) w.again({ ...o, signed: true });
  else o.refused(`${ran.error} — nothing ${w.done}`);
  d.changed();
};

/** The form as it stands with nothing pending: no `opening`, and `refused` only where there is a why. */
const settled = (p: NewPick, refused?: string): NewPick => ({ on: p.on, offers: p.offers, model: p.model, effort: p.effort, ...(p.read === true ? { read: true } : {}), ...(p.fallback === true ? { fallback: true } : {}), ...(p.agents === true ? { agents: true, open: p.open ?? [] } : {}), ...(refused === undefined ? {} : { refused }) });

/** The CLIs you can drive here, off the daemon's own checks (`room.clis`: no CLI is run for it), into the form while
 *  it is still open — greyed where the folder is not a repo yet. The agents form, with nothing picked yet, picks its
 *  first answer then. `changed` asks for the frame that draws them: the answer lands after the click's frame is out,
 *  and on a home where nothing else moves the box sat on Briefy alone until a key (task row 116). */
const offered = (s: Session, changed: () => void): void => {
  withClis(s, (clis) => {
    const pick = s.state().ui.newPick;
    if (pick === undefined || s.state().ui.newTask === null) return;
    const next = { ...pick, offers: clis, read: true as const };
    // `+` with no key for Briefy starts on the first agent that can run (`capsule.ts startOn`).
    s.patch({ newPick: next.agents === true && next.on === TASK ? firstWho(next) : startOn(next, s.state().extra.fronts) });
    changed();
  }, (why) => {
    const pick = s.state().ui.newPick;
    if (pick === undefined || s.state().ui.newTask === null || pick.switching !== undefined) return;
    s.patch({ newPick: { ...pick, refused: `could not list agents — ${why}` } });
    changed();
  });
};

/** The daemon's list of models and keys, read again: kept — and a key saved while `+` is up puts its chip back on
 *  Briefy, where it fell to an agent for want of one (`capsule.ts keyLanded`). */
export const landFronts = (s: Session, fronts: FrontListResult): void => {
  s.setExtra((x) => ({ ...x, fronts }));
  const back = keyLanded(s.state().ui.newPick, fronts);
  if (back !== null) s.patch({ newPick: back });
};

/** The daemon's list of the CLIs you can drive here; the form hears why it could not be read. */
const withClis = (s: Session, then: (clis: RoomClis) => void, refused?: (why: string) => void): void => {
  void s.props.client.call('room.clis').then((r) => {
    const clis = roomClisResult.safeParse(r.ok ? r.value : null);
    if (clis.success) then(clis.data);
    else refused?.(r.ok ? 'unexpected response' : r.error);
  });
};

/** `+`: the form, on what you are in — the CLI you hold, else Briefy — and the CLIs you can drive here, drawn once
 *  they are in (`changed`). */
export const openForm = (s: Session, changed: () => void, cli?: string): boolean => {
  const st = s.state();
  const held = st.ui.attached === null ? undefined : st.tree.tasks[st.ui.attached];
  const on = cli ?? (held?.room === true && st.ui.attached !== null ? (lastWorkerOf(st.tree, st.ui.attached)?.adapter ?? TASK) : TASK);
  s.patch({ newTask: '', newPick: { on, offers: on === TASK ? [] : [{ id: on, models: [] }], model: 0, effort: 0 } });
  offered(s, changed);
  return true;
};

/** The strip's + and its keys share the folder check and the form, including over another dialog. */
export const newTask = (s: Session, changed: () => void, addFolder: () => void): boolean => {
  if (s.state().attached.folder === '') {
    addFolder();
    return true;
  }
  const st = s.state();
  s.patch({ focus: holdingKeys(st.ui) ? st.ui.focus : 'input', rowMenu: null, browse: null, screen: null, surface: null, confirm: null, picking: false, prefix: false, cardHidden: s.derived().question?.questionId ?? st.ui.cardHidden });
  if (st.ui.newTask !== null && st.ui.newPick?.switching === undefined) return true;
  return openForm(s, changed);
};

/** What an open agent's row says of it: the head word its crew row wears. */
const agentWord = (t: Tree['tasks'][string]): string => {
  if (closedRoom(t)) return 'closed';
  if (signedOutRoom(t)) return 'not signed in';
  return t.state === 'done' ? 'checked' : 'running';
};

/** The agents open in this project, newest first, as the agents form lists them. */
export const openAgentsOf = (tree: Tree): readonly OpenAgent[] =>
  tree.order
    .filter((taskId) => openRoom(tree.tasks[taskId]))
    .toReversed()
    .flatMap((taskId) => {
      const t = tree.tasks[taskId];
      return t === undefined ? [] : [{ taskId, cli: lastWorkerOf(tree, taskId)?.adapter ?? '', word: agentWord(t), brief: t.brief.split('\n')[0] ?? '', ...(t.name === '' ? {} : { name: t.name }) }];
    });

/** `▸ agents` on the tab strip (2026-10-05): `+`'s box on your own agents — the ones open here, newest first and the
 *  first of them picked, then the CLIs to start one on. Pressed again while it is up, it shuts. */
export const openAgents = (s: Session, changed: () => void): boolean => {
  const st = s.state();
  if (st.ui.newTask !== null && st.ui.newPick?.agents === true) {
    s.patch({ newTask: null });
    return true;
  }
  const open = openAgentsOf(st.tree);
  s.patch({ newTask: '', newPick: firstWho({ on: TASK, offers: [], model: 0, effort: 0, agents: true, open }) });
  offered(s, changed);
  return true;
};

/** The agents form's Enter on an agent open here, and a click on its row in the sidebar (task row 65): its own tab —
 *  or a new one wearing its mark, where it has none any more — and its keys, as a click on its tab gives them
 *  (`held-clicks.ts`). The terminal you held is left the `^Q` way first. `toggle` is the bar's attach word: `^Q` while
 *  a terminal is yours, `^A a` while none is. */
export const goToRoom = (s: Session, toggle: () => void, taskId: string): void => {
  const st = s.state();
  const task = st.tree.tasks[taskId];
  const cli = lastWorkerOf(st.tree, taskId)?.adapter ?? '';
  const mark = st.ui.newPick?.offers.find((o) => o.id === cli)?.mark;
  s.patch({ newTask: null });
  if (task === undefined) return;
  if (st.ui.attached !== null && st.ui.attached !== taskId) toggle();
  toItsTab(s, taskId, { cli, mark });
  if (s.state().ui.attached === taskId) s.patch({ focus: 'pty' });
  else if (openRoom(task)) toggle();
};

/** The agent's own tab in front, selected — a new one wearing its mark where it has none any more. */
const toItsTab = (s: Session, taskId: string, o: { readonly cli: string; readonly mark: string | undefined }): void => {
  const c = s.state().ui.cockpit;
  const home = c.tabs.some((t) => panesIn(t.tree).some((id) => t.panes[id]?.subject === taskId));
  s.patch({ cockpit: selectedIn(home ? c : newTab(c, { label: driveLabel({ taskId, mark: o.mark ?? '' }) }), taskId), selected: taskId });
  if (!home && o.mark === undefined) markTab(s, taskId, o.cli);
};

/** A task opened from a row — the sidebar's, the board's, a `#N` in the conversation (task row 65): one of your own agents
 *  on its own tab with your keys, as `▸ agents` does; a task of Briefy's own leaves another terminal's keys first. */
export const openTask = (s: Session, toggle: () => void, taskId: string): true => {
  const st = s.state();
  if (openRoom(st.tree.tasks[taskId])) goToRoom(s, toggle, taskId);
  else if (holdingKeys(st.ui) && st.ui.attached !== taskId) toggle();
  s.patch(openDiff(s.state().ui, taskId, false));
  return true;
};

/** A tab opened where no form had listed the CLIs — a click on the agent's row: it opens at once as `#N`, and wears its
 *  CLI's mark once the daemon's list of them says it, as the form's own rows do; and one whose agent a switch carried on
 *  in another CLI wears that one's (`tab-marks.ts`, task row 113). */
export const markTab = (s: Session, taskId: string, cli: string): void => {
  withClis(s, (clis) => {
    const mark = clis.find((c) => c.id === cli)?.mark ?? '';
    if (mark !== '') s.patch({ cockpit: markedTab(s.state().ui.cockpit, taskId, driveLabel({ taskId, mark })) });
  });
};

/** **A tab at once for an agent still starting** (2026-12-13: the box stood over everything until the daemon answered, with
 *  nothing else to do meanwhile): `close` takes it away and says whether you were still on it. */
const startingTab = (s: Session, d: RoomDeps, name: string): { readonly here: () => boolean; readonly close: () => void } => {
  const back = tabOf(s.state().ui.cockpit).id, held = s.state().ui.attached, { folder } = s.state().attached;
  // The CLI you were in is left the `^Q` way, as going into another leaves it (`enterRoom`).
  if (held !== null) d.call('task.detach', { taskId: held });
  const title = `Opening ${name}`;
  openReading(s, title)(`Starting ${name}. It takes this tab as soon as it is up; the other tabs and the chat stay yours.`, { pending: true });
  const { id, tree } = tabOf(s.state().ui.cockpit);
  const here = (): boolean => s.state().attached.folder === folder && !s.state().ui.cockpit.front && tabOf(s.state().ui.cockpit).id === id;
  return {
    here,
    close: () => {
      // Another project's tabs are numbered alike, and are not this one's to close.
      if (s.state().attached.folder !== folder) return;
      // …and one you closed by hand has given its id back: what opened on it since is yours.
      const c = s.state().ui.cockpit, at = c.tabs.findIndex((t) => t.id === id && t.label === title);
      if (at >= 0) s.patch({ cockpit: here() ? selectTab(dropTab(c, at), back) : dropTab(c, at) });
      // Its words go with it: the agent's own tab takes the same pane id, and was drawn under them (live, 2026-12-15).
      const panes = new Set(panesIn(tree));
      s.patch({ commandReads: Object.fromEntries(Object.entries(s.state().ui.commandReads ?? {}).filter(([pane, read]) => !(panes.has(pane) && read.title === title))) });
    },
  };
};

/** A CLI the daemon listed with no sign-in to wait on: it opens with nothing more asked. */
const startsNow = (form: NewPick | undefined, cli: string): form is NewPick => form?.offers.some((c) => c.id === cli && c.login === undefined) === true;

/** The form's Enter on a CLI: the form closes and the CLI's tab stands at once, saying it starts; the CLI then takes it
 *  and your keys. One that waits on its sign-in keeps the box, which says so. Refused — the CLI missing or too old, a
 *  repo with files and no commit — the box comes back, says why and has your words (the review, 2026-10-01). */
export const openFromForm = (s: Session, d: RoomDeps, pick: RoomPick & { readonly cli: string }): void => {
  /** The form's offer for the CLI as the daemon's answer has it now: what its row and its lines say. */
  const restated = (waits: RoomWaits, o: { readonly opening: boolean }): void => {
    const form = s.state().ui.newPick;
    const offers = form?.offers.map((c) => (c.id === waits.id ? { ...c, login: waits.login, ...(waits.asks === undefined ? {} : { asks: waits.asks }) } : c));
    if (form !== undefined && offers !== undefined) s.patch({ newPick: { ...settled({ ...form, offers }), ...(o.opening ? { opening: true } : {}) } });
  };
  const was = s.state().ui;
  const name = was.newPick === undefined ? pick.cli : nameOf(was.newPick, pick.cli);
  let starting = startsNow(was.newPick, pick.cli) ? startingTab(s, d, name) : null;
  if (starting !== null) s.patch({ newTask: null });
  /** The box as you left it — true where it is up to say why. Not over what you went on to: there the corner says it. */
  const boxBack = (why: string): boolean => {
    if (starting === null) return true;
    const here = starting.here() && s.state().ui.newTask === null && was.newPick !== undefined;
    starting.close();
    starting = null;
    if (here) s.patch({ newTask: was.newTask, newPick: was.newPick });
    else {
      // The words given to it are on ↑ then, as a line the composer sent is.
      if ((was.newTask ?? '') !== '') updateDraft(s, (e) => remembered(e, was.newTask ?? ''));
      d.say(`${name} did not open — ${why}`);
    }
    return here;
  };
  openRoomOn(s, d, pick, { ...(was.newPick?.refused === undefined ? { asked: true as const } : {}),
    waiting: () => starting?.here() ?? true,
    moved: () => { starting?.close(); },
    refused: (why) => {
      if (!boxBack(why)) return;
      const form = s.state().ui.newPick;
      if (form !== undefined) s.patch({ newPick: settled(form, why) });
    },
    opened: () => {
      if (starting === null) s.patch({ newTask: null });
      else starting.close();
    },
    // Its rooms run on a key: the form's hidden field takes it, your words kept.
    keyed: (waits) => {
      if (boxBack('it needs a key: + takes it')) restated(waits, { opening: false });
    },
    signing: (waits) => {
      if (boxBack('it is signing in first')) restated(waits, { opening: true });
    },
  });
  const form = s.state().ui.newPick;
  if (form !== undefined && starting === null) s.patch({ newPick: { ...settled(form), opening: true } });
};

/** A row that left the crew — here or from another client (row 20) — takes the selection, the keys and its tabs with it:
 *  the diff pane follows the selection and must not stand on a row the crew no longer draws, and a removed agent's tab
 *  on the strip was a terminal of nothing (the owner, 2026-10-05). */
const leftCrew = (s: Session, taskId: string): void => {
  const ui = s.state().ui;
  s.patch({
    cockpit: closeTaskTabs(ui.cockpit, taskId),
    ...(ui.selected === taskId ? { selected: null } : {}),
    ...(ui.attached === taskId ? { attached: null, focus: 'input' as const } : {}),
  });
};

/** A row removed from the crew, or an agent of yours stopped or never opened, which has no terminal left to show: its
 *  selection, keys and tabs go with it. */
export const agentLeft = (s: Session, e: Stamped): void => {
  if (e.type === 'task.dismissed' || (e.type === 'task.failed' && s.state().tree.tasks[e.taskId]?.room === true)) leftCrew(s, e.taskId);
};
