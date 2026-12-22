// A definitive refusal ends publication; an interrupted operation still needs reconciliation.
export class RepairRefused extends Error {}
/** A repair whose PR host did not take it: it keeps its place and is sent again on the watch's next read. */
export class RepairWaits extends Error {}
