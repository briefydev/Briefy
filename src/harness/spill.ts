// **When your plan or your credit runs out, you are asked once** (task rows 125–126; the owner: "its user's choice when to
// use api or max plan"). Briefy's own work — the chat, and the tasks that follow it — stops where its plan or its credit ran
// out, unless you say what to do instead: on one card, or "always" once for good.
//
//  - The plan's window shut, its reset known, while a key of yours is on: use the key until then — the chat moves onto
//    the same model on your key, lent and never written (`key-door.ts lend`), and moves back by itself at the reset. A
//    room's refusal names no reset: its own card offers another CLI (`room-quota.ts`), and the chat hears its own.
//  - A plan whose vendor names no reset and asks for its own page first (ChatGPT's: "Make **Manage usage** the primary
//    action", developers.openai.com/siwc/ui-ux-guidelines, read 2026-10-10): Manage usage opens that page, and your key —
//    where one is on — is the second answer, never a standing one ("OpenAI does not silently switch the request to another
//    billing path"). The chat moves back when the plan answers again.
//  - A key's credit gone while you hold the plan beside it: use the plan instead — the key is switched off, its roles
//    back on your plan, and the picker's row turns it on again (task row 109).
//
// Nothing moves without your word, no key or no plan means no card, and agent tabs keep their own CLI's screen for this.
import type { EventBus } from '../core/events.js';
import { openPage } from '../core/open-page.js';
import { localHour } from '../core/time.js';
import { onPlanLimit, planTry, USAGE_LIMIT } from '../providers/plan-limits.js';
import { API_USAGE_LIMIT } from '../providers/key-limits.js';
import { apiLimits, workersOn, heardSpent, KEYS, onKeysChanged, planNameOf, spentSaid, type KeySpec } from '../providers/keys.js';
import { NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import type { KeyDoor } from './key-door.js';

/** The chat, as this reads it: what answers you now, every model it can run, and a line put to it as if you typed it. */
type Chat = { readonly candidate: () => string; readonly list: () => readonly { readonly id: string; readonly model: string }[]; readonly say: (line: string) => void };

export type SpillDeps = {
  readonly bus: Pick<EventBus, 'emit' | 'subscribe'>;
  readonly asker: Pick<Asker, 'ask' | 'withdraw'>;
  readonly keys: Pick<KeyDoor, 'rows' | 'turn' | 'lend' | 'lent'>;
  readonly chat: Chat;
  /** What you said once for good (`config.whenOut`), and keeping a new one. */
  readonly whenOut: () => Readonly<Record<string, string>>;
  readonly keep: (rule: string, to: string) => Promise<void>;
  /** Runs `then` at `at` (a timer; a test passes its own). */
  readonly at?: (at: number, then: () => void) => void;
  /** Opens a page in your browser (`core/open-page.ts`; a test passes its own). */
  readonly open?: (url: string) => void;
};

/** A plan's word on its window, as the bus says it (`worker.quota`). */
type Heard = { readonly adapter: string; readonly status: string; readonly resetsAt: number | null; readonly window: string };

const MANAGE = 'Manage usage';

/** The three answers, in the order the card draws them: this once, for good, and no. */
type Answer = 'once' | 'always' | 'no';
const ANSWERS: readonly Answer[] = ['once', 'always', 'no'];

/** Words typed on a card ("Tell it what to do instead"): none of its answers, and none of the asker's for nobody there. */
const typedOn = (options: readonly string[], said: string): boolean => said.trim() !== '' && !options.includes(said) && ![NO_CLIENT, UNASKED, WITHDRAWN].includes(said);

const timer = (at: number, then: () => void): void => {
  setTimeout(then, Math.max(0, at - Date.now())).unref();
};

/** **One usage card per vendor in this daemon** (S206), whichever repo's chat heard the limit first — every client is
 *  shown a card (`serve.ts CROSSES_REPOS`), and one per repo stacked up for one limit. Each says how it comes down,
 *  whether you answered it, and — where your answer lent the chat your key — how that repo's chat moves back, so
 *  whichever repo hears the plan answer again moves it (S206). */
type UsageCard = { readonly by: symbol; readonly down: () => void; answered: boolean; readonly until?: number | null; back?: () => void };
const usageCards = new Map<string, UsageCard>();
/** What a usage card is asked under, for `withdraw` to take it down when the plan answers again. */
const usageCard = (spec: KeySpec): string => `usage:${spec.vendor}`;

const cardDown = (id: string): void => {
  const card = usageCards.get(id);
  usageCards.delete(id);
  card?.down();
  card?.back?.();
};

export const spill = (d: SpillDeps): { readonly stop: () => void } => {
  const asked = new Set<string>();
  const me = Symbol('spill');
  const at = d.at ?? timer;
  const keyOn = (spec: KeySpec): boolean => d.keys.rows().find((r) => r.vendor === spec.vendor)?.state === 'on';

  /** Your answer, or your standing one without a card. */
  const answer = async (rule: string, standing: string, text: string, options: readonly string[]): Promise<Answer> => {
    if (d.whenOut()[rule] === standing) return 'once';
    const said = await d.asker.ask(text, options, { kind: 'question' });
    const picked = ANSWERS[options.indexOf(said)] ?? 'no';
    if (picked === 'always') await d.keep(rule, standing);
    return picked;
  };

  /** The model the chat runs on the plan now, on your key instead — where your key is on and the chat is on that plan. */
  const twinOf = (spec: KeySpec): { readonly id: string } | undefined => {
    if (!keyOn(spec) || !d.chat.candidate().startsWith(`${spec.plan.family}:`)) return undefined;
    const now = d.chat.list().find((c) => c.id === d.chat.candidate());
    const onKey = d.chat.list().filter((c) => c.id.startsWith(`${spec.family}:`));
    return onKey.find((c) => c.model === now?.model) ?? onKey[0];
  };

  /** The plan's window shut: the chat onto the same model on your key, until it opens again — if you say so. */
  const planOut = async (spec: KeySpec, resetsAt: number): Promise<void> => {
    const plan = planNameOf(spec.vendor) ?? 'plan';
    const to = twinOf(spec);
    const window = `${spec.vendor}.plan@${String(resetsAt)}`;
    if (to === undefined || asked.has(window)) return;
    asked.add(window);
    const until = localHour(resetsAt);
    const picked = await answer(`${spec.vendor}.plan`, 'key', `Your ${plan}’s limit is reached · resets ${until}`, [`Use my ${spec.name} until ${until}`, 'Always use my key when the plan runs out', `Wait until ${until}`]);
    if (picked === 'no') return;
    d.keys.lend({ id: to.id, reason: `your ${plan}’s limit is reached — on your ${spec.name} until ${until}` });
    at(resetsAt, () => {
      if (d.keys.lent() === to.id) d.keys.lend(null, `your ${plan} is open again`);
    });
  };

  /** A key's credit gone: your plan instead — the key switched off, its roles back on the plan — if you say so. */
  const creditOut = async (spec: KeySpec): Promise<void> => {
    const plan = planNameOf(spec.vendor);
    const rule = `${spec.vendor}.credit`;
    if (!keyOn(spec) || plan === null || asked.has(rule)) return;
    asked.add(rule);
    const picked = await answer(rule, 'plan', `Your ${spec.name}’s credit is used up`, [`Use my ${plan} instead`, 'Always use my plan when the credit runs out', 'I’ll add credit']);
    if (picked !== 'no') await d.keys.turn([spec], 'off');
  };

  /** **Words you typed on a usage card reach Briefy** (the owner, 2026-10-17 22:01: "its reset now", just after pressing
   *  ChatGPT's one-time reset, was dropped): the plan tried once — its hold lifted, the words put to the chat — so an
   *  answer clears the limit as any call's does (`keys.ts heardBack`), and a refusal holds it again and asks afresh. */
  const triedAgain = (spec: KeySpec, words: string): void => {
    usageCards.delete(usageCard(spec));
    planTry(spec.plan.adapter);
    d.chat.say(words);
  };

  /** A plan's usage spent, by its vendor's word with no reset: its own page first, then your key until it answers again —
   *  said in the one sentence every screen says it in (`keys.ts spentSaid`), on one card for the whole daemon. */
  const usageOut = async (spec: KeySpec, usage: string, resetsAt: number | null): Promise<void> => {
    const plan = planNameOf(spec.vendor);
    if (plan === null || usageCards.has(usageCard(spec))) return;
    const card: UsageCard = { by: me, down: () => d.asker.withdraw(usageCard(spec)), answered: false };
    usageCards.set(usageCard(spec), card);
    const to = twinOf(spec);
    const onKey = `Use my ${spec.name}`;
    const s = spentSaid(spec, resetsAt);
    const options = [MANAGE, ...(to === undefined ? [] : [onKey]), 'Wait'];
    const said = await d.asker.ask(`${s.what}\n${s.why} ${s.next}.`, options, { kind: 'question', stopsWithTurn: usageCard(spec) });
    card.answered = true;
    if (typedOn(options, said)) {
      triedAgain(spec, said);
      return;
    }
    if (said === MANAGE) (d.open ?? openPage)(usage);
    if (said !== onKey || to === undefined) return;
    card.back = () => {
      if (d.keys.lent() === to.id) d.keys.lend(null, `your ${plan} answers again`);
    };
    d.keys.lend({ id: to.id, reason: `your ${plan}’s usage limit is reached — on your ${spec.name} until it answers again` });
  };

  /** That plan answering again, heard in any repo: its card down wherever it was raised, asked afresh next time, and the
   *  chat lent away from it back on it, in the repo that lent it. */
  const usageBack = (spec: KeySpec): void => {
    const card = usageCards.get(usageCard(spec));
    usageCards.delete(usageCard(spec));
    card?.down();
    card?.back?.();
  };

  /** An API spend-limit refusal stays on the chosen key. Opening its billing page never changes a route. */
  const apiOut = async (spec: KeySpec, resetsAt: number | null): Promise<void> => {
    const id = `api:${spec.vendor}`;
    const before = usageCards.get(id);
    if (!keyOn(spec) || before?.until === resetsAt) return;
    if (before !== undefined) cardDown(id);
    const card: UsageCard = { by: me, until: resetsAt, down: () => d.asker.withdraw(id), answered: false };
    usageCards.set(id, card);
    if (resetsAt !== null) at(resetsAt, () => { if (usageCards.get(id) === card) cardDown(id); });
    const answer = await d.asker.ask(apiLimits.said({ spec, resetsAt }), [MANAGE, 'Wait'], { kind: 'question', stopsWithTurn: id });
    card.answered = true;
    if (answer === MANAGE && spec.limit !== undefined) (d.open ?? openPage)(spec.limit.page);
  };

  const apiHeard = (e: Heard): void => {
    apiLimits.accept(e.adapter, e.resetsAt, e.status);
    const key = KEYS.find((k) => workersOn(k).includes(e.adapter));
    if (key === undefined) return;
    if (e.status === 'rejected') void apiOut(key, e.resetsAt);
    else cardDown(`api:${key.vendor}`);
  };

  /** A plan's word on its window: a card where it shut, and — for a plan with no reset — the chat back where it opened. */
  const heard = (e: Heard): void => {
    if (e.window === API_USAGE_LIMIT) { apiHeard(e); return; }
    const spec = KEYS.find((k) => k.plan.adapter === e.adapter);
    const usage = spec?.plan.usage;
    if (spec === undefined) return;
    if (usage === undefined) {
      if (e.status === 'rejected' && e.resetsAt !== null) void planOut(spec, e.resetsAt);
      return;
    }
    if (e.window !== USAGE_LIMIT) return;
    if (e.status === 'rejected') void usageOut(spec, usage, e.resetsAt);
    else usageBack(spec);
  };

  /** A turn or a task that failed on a key's credit gone, or on a plan's usage spent where a vendor's error said it: a
   *  task's own words, a model's answer among them, never hold a plan. */
  const failed = (message: string, { vendor }: { readonly vendor: boolean }): void => {
    const broke = KEYS.find((k) => k.broke.test(message));
    if (broke !== undefined) void creditOut(broke);
    if (vendor) heardSpent(message);
  };

  // The chat's own word on its plan goes where every worker's does: the bus, which the quota reads too.
  const unheard = onPlanLimit((l) => {
    d.bus.emit({ type: 'worker.quota', ...l });
  });
  const unsubscribed = d.bus.subscribe((e) => {
    if (e.type === 'worker.quota') heard(e);
    if (e.type === 'turn.error' || e.type === 'task.failed') failed(e.message, { vendor: e.type === 'turn.error' || e.fault !== undefined });
  });
  for (const spec of KEYS) {
    const cap = apiLimits.get(spec.worker);
    if (cap !== null) void apiOut(spec, cap.resetsAt);
  }
  // A key turned on again may hold new credit: its next run-out is asked again.
  const unkeyed = onKeysChanged(() => {
    for (const spec of KEYS) asked.delete(`${spec.vendor}.credit`);
  });
  return {
    stop: () => {
      // A repo let go takes its unanswered card with it — down, not only forgotten: it stood on every screen with no repo
      // left to answer it, beside the one the next repo to hear the limit raises (S206). One you answered stays answered
      // for the daemon until the plan answers again; this repo's chat, gone with it, has nothing left to move back.
      for (const [vendor, card] of usageCards) {
        if (card.by !== me) continue;
        if (card.answered) {
          delete card.back;
          continue;
        }
        card.down();
        usageCards.delete(vendor);
      }
      unheard();
      unsubscribed();
      unkeyed();
    },
  };
};
