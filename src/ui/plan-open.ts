// `^G` with no row selected: open the plan waiting for you in your editor and take the terminal back (§12
// phase 3). The daemon says which file — the client never guesses at a path — and what you saved is what the
// card approves, because the card re-reads the file before it runs anything. With the daemon on another machine
// the file is there, and so is the editor that opens it (`briefy --host`).
import type { Client, There } from './client.js';
import { editorOn, noEditorThere, type Handed } from './handover.js';
import { FAILED, type Tell } from './live.js';

export type PlanOpen = { readonly client: Client; readonly say: Tell; readonly io: Handed; readonly env: Readonly<Record<string, string | undefined>>; readonly there?: There; /** The goal whose plan is on screen. */ readonly goalId?: string };

export const openPlan = async (d: PlanOpen): Promise<void> => {
  const where = await d.client.call('plan.file', d.goalId === undefined ? {} : { goalId: d.goalId });
  if (!where.ok || typeof where.value !== 'string') {
    d.say(where.ok ? 'no plan is waiting for you' : where.error, '', where.ok ? {} : FAILED);
    return;
  }
  const ran = await d.io.handOver(editorOn(d.env, [where.value], d.there));
  const none = noEditorThere(ran, d.there);
  d.say(none ?? (ran.ok ? `edited ${where.value}` : `could not open your editor: ${ran.error}`), '', none === null && ran.ok ? {} : FAILED);
};
