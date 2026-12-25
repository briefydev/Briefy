// An agent's own permission dialog as a card (owner 2026-12-02: "in agent mode i dont get cards to approve in mobile").
// A room's CLI draws its dialog at the Mac, and its hook waits for this card meanwhile (`room-terminal.ts permitted`):
// the same card a worker's call raises, so every client — the phone too — shows and answers it as one. Your allow or
// deny settles the dialog; a card taken down — the dialog answered at the Mac first, the room stopped — or never
// answered settles nothing, and the dialog stays the Mac's. Nothing here decides for you: no dial, rule or grant answers
// it, since the room is yours to drive and its CLI asked you.
import { randomUUID } from 'node:crypto';
import type { EventBus } from '../core/events.js';
import type { RoomPermit } from '../workers/adapter.js';
import type { Asker } from './ask.js';

const CHOICES: readonly string[] = ['allow', 'deny'];

/** The card for `taskId`'s dialog, raised by `who` (its worker), answered with your allow or deny alone. */
export const roomPermit = (o: { readonly asker: Asker; readonly bus: Pick<EventBus, 'emit'> }, taskId: string, who: () => string): RoomPermit => async (req, signal, how) => {
  const requestId = `room-${taskId}-${randomUUID()}`;
  const workerId = who();
  o.bus.emit({ type: 'permission.request', ...req, requestId, taskId, workerId });
  const answer = await o.asker.ask(`${workerId}: ${req.what}`, CHOICES, { input: req.input, id: requestId, taskId, kind: 'permission', detail: { who: workerId, run: req.what, reach: req.blastRadius, reversible: req.reversible }, stopsWithTask: true, signal, ...how });
  // Every card ends with its decision, as a worker's does (`permissions.ts askTheUser`), or the board's worker waits on
  // it for good. One taken down — answered at the Mac, the room stopped — is closed already, so it adds no refusal.
  o.bus.emit({ type: 'permission.decision', requestId, decision: answer === 'allow' ? 'allow' : 'deny' });
  return answer === 'allow' || answer === 'deny' ? answer : null;
};
