// Which connection of the person's browser a tab number belongs to: a number from an earlier connection must never
// address a tab of its replacement. Every connect and disconnect starts a new one (`clients/browser.ts`).
let version = 0;

/** The connection now: captured before a call that may outlive it. */
export const linkVersion = (): number => version;

/** A connection began or ended: tab numbers from before it address nothing. */
export const newLink = (): void => {
  version += 1;
};
