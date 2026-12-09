// What this daemon sends a phone that is put away, started together with its dial: each card (`relay-push.ts`), the
// day's summary (`relay-summary.ts`) and the Live Activity's counts (`relay-activity.ts`).
import { readConfig } from '../core/config.js';
import type { EventBus, Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { fleetCounts, type FleetCounts, type FleetDeps } from './fleet-counts.js';
import { activityRoute, keepEnded, startActivity } from './relay-activity.js';
import type { RelayConfig } from './relay-keys.js';
import { PUSH_GATEWAY, pushRoute, spendTicket, startPushing, type Tickets } from './relay-push.js';
import { startSummaries, summaryEvents, summaryRoute } from './relay-summary.js';
import type { Route } from './serve.js';

/** What the pushes are made of, across every project. */
export type PhoneReads = { readonly events: (from: number) => readonly Stamped[]; readonly counts: () => Promise<FleetCounts | null> };
export const phoneReads = (d: FleetDeps & { readonly store: Pick<Store, 'recent'> }): PhoneReads => ({ events: summaryEvents(d.store), counts: () => fleetCounts(d) });

/** The daemon's router, for a phone: what it registers here is the daemon's own. */
export const phoneRoute = (route: Route, path: string): Route => activityRoute(summaryRoute(pushRoute(route, path), path), path);

type Phones = PhoneReads & { readonly bus: EventBus; readonly relay: Pick<RelayConfig, 'id' | 'sealKey'>; readonly path: string; readonly log: (line: string) => void };

export const startPhones = (o: Phones): { readonly watch: (until: number) => void; readonly stop: () => void } => {
  const sender = (kind: Tickets) => ({ tickets: async () => (await readConfig(o.path)).relay[kind], spend: (ticket: string) => spendTicket(o.path, ticket, kind), gateway: PUSH_GATEWAY, log: o.log });
  const sealed = { ...sender('pushTickets'), id: o.relay.id, sealKey: o.relay.sealKey };
  const pushing = startPushing({ ...sealed, bus: o.bus });
  const summaries = startSummaries({ ...sealed, path: o.path, events: o.events });
  const activity = startActivity({ ...sender('activityTickets'), bus: o.bus, counts: o.counts, ended: (at) => keepEnded(o.path, at) });
  return { watch: activity.watch, stop: () => { pushing(); summaries(); activity.stop(); } };
};
