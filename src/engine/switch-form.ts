// `s` on a row (task row 50): the `+` form's three rows — the CLI, its model, the model's effort — on the task you are
// moving, never a second picker beside it (§5). It opens on what the task runs on now, the daemon's offers filling it
// (`task.offers`: a worker's adapters, or the CLIs an agent can go on in, each with where it stands on a login — task row
// 113); Enter asks `task.switch` and the box says the answer or keeps your words with the refusal. A CLI with no login to
// run on is never switched to: its sign-in runs first, on this terminal, as `+`'s opening runs it (`room-open.ts waited`),
// or its key goes in the form's field — and the switch is asked again.
import { roomClisResult, type RoomWaits } from '../core/rpc.js';
import { bareModel } from '../providers/models.js';
import { lastWorkerOf } from '../ui/tree.js';
import { choicesOf, type NewPick, type SwitchAsk } from '../ui/new-form.js';
import { waitsIn, type Answered, type RoomDeps } from './room-open.js';
import { RESUMING_ROW, roomHead, STARTING_ROW, SWITCHING_ROW, switchStepOf } from '../core/words.js';
import type { Result } from '../core/result.js';
import type { Session } from './session.js';

/** The model the task runs on, as the form numbers it — 0, the CLI's own, where it is not listed. */
const modelAt = (pick: NewPick, model: string): number => Math.max(0, choicesOf(pick).models.findIndex((m) => m !== '' && bareModel(m) === bareModel(model)));

/** The form on what the task runs on now, before the daemon's offers fill it. */
const formOn = (s: Session, taskId: string): NewPick => {
  const st = s.state();
  const from = lastWorkerOf(st.tree, taskId)?.adapter ?? '';
  const room = st.tree.tasks[taskId]?.room === true;
  return { on: from, offers: [{ id: from, models: [] }], model: 0, effort: 0, row: room ? 'cli' : 'model', switching: { taskId, from, room } };
};

/** The offers in: a worker opens on the model it runs; an agent on the first other CLI that can take it now, else the
 *  first other — the same one keeps its session, on another model. */
const filled = (pick: NewPick, offers: NewPick['offers'], running: string): NewPick => {
  const from = pick.switching?.from ?? pick.on;
  const others = offers.filter((o) => o.id !== from);
  const ready = others.find((o) => o.login === undefined && o.unavailable === undefined) ?? others[0];
  const on = pick.switching?.room === true ? (ready?.id ?? from) : from;
  const next: NewPick = { ...pick, offers, on };
  return { ...next, model: on === from ? modelAt(next, running) : 0 };
};

/** `s` on a row: the form on what the task runs on now, filled — and drawn, `changed` — once the daemon's offers land
 *  (task row 116: an answer after the frame is out was drawn only at the next key). */
export const openSwitch = (s: Session, taskId: string, changed: () => void): void => {
  s.patch({ newTask: '', newPick: formOn(s, taskId) });
  void s.props.client.call('task.offers', { taskId }).then((r) => {
    const offers = roomClisResult.safeParse(r.ok ? r.value : null);
    const pick = s.state().ui.newPick;
    if (pick?.switching?.taskId !== taskId || s.state().ui.newTask === null) return;
    const next = offers.success ? filled(pick, offers.data, lastWorkerOf(s.state().tree, taskId)?.model ?? '')
      : { ...pick, refused: `could not list switch models — ${r.ok ? 'unexpected response' : r.error}` };
    s.patch({ newPick: next });
    changed();
  });
};

/** The form as it stands with nothing pending — its CLI, rows and the task it moves kept — and `refused` where there is
 *  a why. A CLI found to run on a key keeps that, so its field comes up (`askingKey`). */
const settled = (now: NewPick, o: { readonly refused?: string; readonly keyed?: RoomWaits } = {}): NewPick => ({
  on: now.on,
  offers: o.keyed === undefined ? now.offers : now.offers.map((c) => (c.id === o.keyed?.id ? { ...c, login: o.keyed.login, ...(o.keyed.asks === undefined ? {} : { asks: o.keyed.asks }) } : c)),
  model: now.model,
  effort: now.effort,
  ...(now.row === undefined ? {} : { row: now.row }),
  ...(now.key === undefined ? {} : { key: now.key }),
  ...(now.switching === undefined ? {} : { switching: now.switching }),
  ...(o.refused === undefined ? {} : { refused: o.refused }),
});

/** How the form hears a sign-in's outcome while it waits on one (`room-open.ts Answered`): refused — your words kept and
 *  why said — or a key to take, its field up. While the sign-in has the terminal the form says so (`opening`). */
const answeredIn = (s: Session, taskId: string): Answered => {
  const now = (): NewPick | undefined => {
    const pick = s.state().ui.newPick;
    return pick?.switching?.taskId === taskId ? pick : undefined;
  };
  return {
    refused: (why) => {
      const pick = now();
      if (pick !== undefined) s.patch({ newPick: settled(pick, { refused: why }) });
    },
    keyed: (waits) => {
      const pick = now();
      if (pick !== undefined) s.patch({ newPick: settled(pick, { keyed: waits }) });
    },
  };
};

/** How often the box reads the agent's row while its switch runs, and the longest it stays once the switch is answered. */
const LOOK_MS = 100;
const UP_MS = 20_000;
/** The row heads of a CLI not up yet: the switch's steps, its start — the row its start leaves blank till the CLI says
 *  something, measured — and, told no words to start on, its working: Codex on a home of its own works a while before
 *  it draws the chat (measured, task row 122). */
const OPENING: ReadonlySet<string> = new Set([SWITCHING_ROW, STARTING_ROW, RESUMING_ROW, '']);
const UNTOLD: ReadonlySet<string> = new Set([...OPENING, 'working']);

/** **An agent's switch, followed on its row** (task row 122): the box keeps the row as it comes — each step's start, for
 *  its bar — and, once the switch is answered, closes when the CLI it went to is up (its own reading on the row), or
 *  after `UP_MS`; a box closed by you lets it go. */
const following = (s: Session, taskId: string, o: { readonly told: boolean }): { readonly up: (then: () => void) => void; readonly stop: () => void } => {
  const asked = Date.now();
  let then: (() => void) | null = null;
  // A task this client has no row for has nothing to follow.
  const up = (line: string | undefined): boolean => line === undefined || !(o.told ? OPENING : UNTOLD).has(roomHead(line)) || Date.now() - asked > UP_MS;
  const ours = (pick: NewPick | undefined): pick is NewPick => pick?.switching?.taskId === taskId && pick.opening === true;
  const look = (): void => {
    const pick = s.state().ui.newPick;
    const line = s.state().tree.tasks[taskId]?.lastAction;
    if (!ours(pick)) {
      stop();
      return;
    }
    // A step is kept till the next: the row its start leaves blank, or the CLI's own word, never takes the box back.
    if (pick.stepped === undefined || (line !== pick.stepped.line && switchStepOf(line ?? '') !== null)) s.patch({ newPick: { ...pick, stepped: { asked, line: line ?? '', at: Date.now() } } });
    if (then !== null && up(line)) {
      stop();
      then();
    }
  };
  const timer = setInterval(look, LOOK_MS);
  const stop = (): void => {
    clearInterval(timer);
  };
  look();
  return { up: (done) => { then = done; look(); }, stop };
};

/** Enter on the form: the switch asked — with this terminal to run a sign-in on, where there is one — and the box closes on
 *  the answer and says it, or keeps your words with why not; an agent's box first follows its switch to the CLI's prompt.
 *  A CLI that waits on its login signs in first, or takes its key in the form's field, and the switch is asked again;
 *  signed in already for this Enter, it is asked once more only. */
export const switchFromForm = (s: Session, d: RoomDeps, ask: SwitchAsk, o: { readonly signed?: true } = {}): void => {
  const form = s.state().ui.newPick;
  if (form !== undefined) s.patch({ newPick: { ...form, opening: true } });
  const follow = form?.switching?.room === true ? following(s, ask.taskId, { told: ask.note !== undefined }) : null;
  void s.props.client.call('task.switch', { ...ask, ...(d.login === undefined ? {} : { hands: true }) }).then((r) => {
    const gone = s.state().ui.newPick?.switching?.taskId !== ask.taskId;
    if (gone || waitsIn(d, r, { s, cli: ask.adapter, done: 'switched', o: { ...answeredIn(s, ask.taskId), ...(form?.refused === undefined ? { asked: true as const } : {}), ...o }, again: () => { switchFromForm(s, d, ask, { signed: true }); } })) follow?.stop();
    else settle({ s, d, ask }, r, follow);
  });
};

/** The switch's answer, the box still on it: why not, kept with your words — or the answer, said once the box closes,
 *  when an agent's CLI is up. */
const settle = ({ s, d, ask }: { readonly s: Session; readonly d: RoomDeps; readonly ask: SwitchAsk }, r: Result<unknown, string>, follow: ReturnType<typeof following> | null): void => {
  if (!r.ok) {
    follow?.stop();
    answeredIn(s, ask.taskId).refused(r.error);
    return;
  }
  const answered = (): void => {
    s.patch({ newTask: null });
    d.say(typeof r.value === 'string' ? r.value : `task #${ask.taskId} switched`);
  };
  if (follow === null) answered();
  else follow.up(answered);
};
