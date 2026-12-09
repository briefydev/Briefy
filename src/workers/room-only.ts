// The CLIs Briefy opens only as your own, in a room (rooms P3, task row 6; the reference's "P3 Any CLI"): the CLI's own
// TUI, driven by you, and nothing of Briefy's own driving — no headless worker, so never a spare, never handed a task,
// never a reviewer (`Capability.roomOnly`). Each is an adapter with a door and nothing else behind it.
import { NO_CONTROLS, type Capability, type RoomDoor, type RoomOnlyId, type WorkerAdapter } from './adapter.js';
import { saying } from './room-terminal.js';

/** What a room-only CLI is, as the pool and the jail read it: its own terminal, its own model calls. */
const capabilityOf = (id: RoomOnlyId, rulesFile: string): Capability => ({
  id,
  // Yours to drive: no headless worker, so nothing of its turn is stopped, steered, gated, metered or capped here. The
  // CLI itself starts inside its room's jail (`pty.ts` `wrapOnTty`), its network through the egress proxy.
  controls: { ...NO_CONTROLS, confinement: 'jail', egress: 'proxied' },
  window: 0,
  toolReliability: 'medium',
  structuredOutput: false,
  cacheSemantics: 'hidden',
  rulesFile,
  quota: 'plan',
  bootMs: 0,
  network: 'self',
  screen: 'pty',
  attach: false,
  models: [],
  roomOnly: true,
});

/** A room-only CLI: `door` makes its room from its capability; a headless spawn is refused in words, never run. */
export const roomOnlyAdapter = (id: RoomOnlyId, rulesFile: string, door: (capability: Capability) => RoomDoor): WorkerAdapter => {
  const capability = capabilityOf(id, rulesFile);
  return {
    capability,
    room: door(capability),
    spawn: (o) => ({
      id: o.workerId,
      capability,
      send: () => saying(`${id} is yours to drive only — /drive ${id}`),
      interrupt: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }),
  };
};
