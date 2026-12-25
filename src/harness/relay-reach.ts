// Whether the daemon's dial reaches its relay, one value for the whole daemon (2026-11-24): the dial says `relay.changed` on
// the daemon's own bus, and each attachment listened on its folder's, so `status.relay` was false for all of them.
type Reach = { readonly up: boolean; /** A phone watches through it. */ readonly phone: boolean };
let now: Reach = { up: false, phone: false };
export const relayReach = (): Reach => now;
export const relayReached = (reach: Reach): void => { now = reach; };
