// Whether the daemon's dial reaches its relay, one value for the whole daemon (2026-11-24): the dial says `relay.changed` on
// the daemon's own bus, and each attachment listened on its folder's, so `status.relay` was false for all of them.
let up = false;
export const relayUp = (): boolean => up;
export const relayReached = (o: { readonly up: boolean }): void => { up = o.up; };
