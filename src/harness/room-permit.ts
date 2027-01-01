// An agent's own permission dialog as a card, as a worker's call raises one: the hook waits for it
// (`room-terminal.ts permitted`) while the CLI draws its dialog at the Mac. An allow or deny settles the dialog; a card
// taken down or never answered leaves it to the Mac. No dial, rule or grant answers it.
import { randomUUID } from 'node:crypto';
import type { EventBus } from '../core/events.js';
import { seenCall, wordsOn } from '../core/seen-card.js';
import type { RoomPermit } from '../workers/adapter.js';
import type { Asker } from './ask.js';

const CHOICES: readonly string[] = ['allow', 'deny'];

/** The card for `taskId`'s dialog, raised by `who` (its worker), answered with your allow or deny alone. */
export const roomPermit = (o: { readonly asker: Asker; readonly bus: Pick<EventBus, 'emit'> }, taskId: string, who: () => string): RoomPermit => async (req, signal, { answers, ...how } = {}) => {
  const requestId = `room-${taskId}-${randomUUID()}`, workerId = who(), seen = seenCall(req), told = { id: requestId, taskId, stopsWithTask: true, signal, ...how } as const;
  if (answers !== undefined) { const said = await o.asker.ask(`${req.what}\n${req.blastRadius}`, [answers.allow, answers.deny], { ...told, kind: 'question' }); return said === answers.allow ? 'allow' : said === answers.deny ? 'deny' : null; }
  o.bus.emit({ type: 'permission.request', requestId, taskId, workerId, tool: req.tool, what: seen.what, blastRadius: seen.blastRadius, reversible: req.reversible, input: req.input, ...wordsOn(req) });
  const answer = await o.asker.ask(`${workerId}: ${req.what}`, CHOICES, { ...told, input: req.input, kind: 'permission', detail: { who: workerId, run: req.what, reach: req.blastRadius, reversible: req.reversible }, cardWords: req });
  // Every card ends with its decision, as a worker's does (`permissions.ts askTheUser`), or the board's worker waits on
  // it for good. One taken down — answered at the Mac, the room stopped — is closed already, so it adds no refusal.
  o.bus.emit({ type: 'permission.decision', requestId, decision: answer === 'allow' ? 'allow' : 'deny' });
  return answer === 'allow' || answer === 'deny' ? answer : null;
};
