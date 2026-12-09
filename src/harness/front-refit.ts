// **The chat settles on a model it can run** (task row 109; the owner: "if i want to switch again from api to normal how are we
// cleanly differentiating"). A key switched off or forgotten takes its rows with it, and a chat on one of them moves — at its
// next quiet moment — to the model you chose, or the default where that is gone too. Switched on again, the chat goes back to
// the model you picked, which the config still names: a move made here is never written, so `/key on` finds your choice.
// Nothing else moves it: a list that grew is no reason to leave the model answering you. A new key pasted over the one the
// chat runs on opens it again on the same model (2026-10-14).
import type { Candidate } from '../providers/index.js';
import { chooseFront, planTwin, startingFront } from '../providers/front.js';
import { KEYS, keyNow, onKeysChanged } from '../providers/keys.js';
import { offlineCandidate } from '../providers/offline.js';
import { isPlanChat } from '../providers/logins.js';

export type { KeyDoor } from './key-door.js';

export type Refit = { readonly to: Candidate; readonly reason: string };
type Setup = Pick<Parameters<typeof startingFront>[2], 'planLogin' | 'planChat'>;

/** A successful opt-out stops the plan turn already running, without replacing the remembered model. */
export const stopPlanChat = (candidate: string, enabled: (() => boolean) | undefined, turn: AbortController | null): void => {
  if (isPlanChat(candidate) && enabled?.() !== true) turn?.abort('plan chat turned off');
};

/** Where the chat on `current` goes when the models it can run changed, or null where it stays. */
export const refitTo = (available: readonly Candidate[], current: string, preferred: string | null, setup: Setup = {}): Refit | null => {
  const wanted = preferred === null ? undefined : available.find((c) => c.id === preferred);
  if (wanted !== undefined) return wanted.id === current ? null : { to: wanted, reason: 'your pick is offered again' };
  if (available.some((c) => c.id === current)) return null;
  const fallback = chooseFront(available, null);
  return fallback === null ? (current === offlineCandidate().id ? null : { to: startingFront([], null, { ownCalls: false, ...setup })?.candidate ?? offlineCandidate(), reason: 'no model is signed in' }) : { to: fallback.candidate, reason: `${current} is not offered now — ${fallback.reason}` };
};

/** The key each family on a key runs on now: a session holds the key it was opened with for its life (each candidate's
 *  provider is made on the key of its day, `providers/index.ts candidates`). */
type KeysSeen = ReadonlyMap<string, string | null>;
const keysSeen = (): KeysSeen => new Map(KEYS.map((k) => [k.family, keyNow(k.vendor)]));

/** The chat on a key you replaced, opened again on the new one — or null where its key is the one it opened on. The owner pasted
 *  a new key and the chat, already on that model, kept sending the old one: 401 twice, then "sign in needed" (2026-10-14). */
export const rekeyed = (available: readonly Candidate[], current: string, was: KeysSeen, now: KeysSeen): Refit | null => {
  const family = current.split(':')[0] ?? '';
  const to = was.get(family) === now.get(family) ? undefined : available.find((c) => c.id === current);
  return to === undefined ? null : { to, reason: 'opened again on your new key' };
};

/** **The same beside the installed CLIs** (own calls on, nothing kept from before): a key change moves the chat onto no
 *  other login by any ranking (`refitTo`'s fallback) — only where your own word puts it. Opened again on a key pasted
 *  over the one it runs on; back on the row this repo chose once it is offered again; and off a key's row whose key you
 *  switched off, or forgot just now (it was here before this change and is not after it), onto that vendor's installed
 *  CLI (`providers/front.ts planTwin`), which is what `/key off` and `/key forget` say of it. Null: it stays, and where
 *  its row is gone with no such CLI here, its next turn says so. */
export const exactFit = (available: readonly Candidate[], at: { readonly current: string; readonly saved: string | null }, keys: { readonly was: KeysSeen; readonly now: KeysSeen }): Refit | null => {
  const rekey = rekeyed(available, at.current, keys.was, keys.now);
  if (rekey !== null || at.saved === null) return rekey;
  const chosen = available.find((c) => c.id === at.saved);
  if (chosen !== undefined) return chosen.id === at.current ? null : { to: chosen, reason: 'your pick is offered again' };
  const twin = planTwin(at.saved, available, { forgotten: goneNow(at.saved.split(':')[0] ?? '', keys) });
  return twin === undefined || twin.to.id === at.current ? null : twin;
};
/** A family's key that was here before this change and is not after it. */
const goneNow = (family: string, keys: { readonly was: KeysSeen; readonly now: KeysSeen }): boolean => (keys.was.get(family) ?? null) !== null && (keys.now.get(family) ?? null) === null;

/** Told after every key change (`providers/keys.ts`): where the chat goes, worked out and applied in the chat's own order — never
 *  inside a turn. A key whose value changed is told to `newKey` first, chat or no chat on it: the supervisor's kept sessions
 *  ran on the old one (2026-10-14). What it gives back stops the listening. */
export const refitOnKeys = (o: { readonly available: () => readonly Candidate[]; readonly current: () => string; readonly preferred: () => string | null; readonly run: (work: () => Promise<void>) => Promise<void>; readonly apply: (fit: Refit) => Promise<void>; readonly newKey: () => void; readonly ownCalls?: () => boolean; readonly keepChat?: () => string; readonly setup?: Setup }): (() => void) => {
  let seen = keysSeen();
  return onKeysChanged(() => {
    const was = seen;
    seen = keysSeen();
    const now = seen;
    void o.run(async () => {
      if (KEYS.some((k) => was.get(k.family) !== now.get(k.family))) o.newKey();
      const available = o.available();
      // A key change cannot replace an installed CLI choice with another login (`refitTo`): beside the CLIs it moves the
      // chat only where your own word puts it (`exactFit`).
      const exact = o.ownCalls?.() === true && o.keepChat?.() !== 'keep';
      const fit = exact ? exactFit(available, { current: o.current(), saved: o.preferred() }, { was, now }) : (refitTo(available, o.current(), o.preferred(), o.setup) ?? rekeyed(available, o.current(), was, now));
      if (fit !== null) await o.apply(fit);
    });
  });
};
