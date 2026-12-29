// Which connection of the person's browser a tab number belongs to: a number from an earlier connection must never
// address a tab of its replacement. Every connect and disconnect starts a new one (`clients/browser.ts`).
let version = 0;

/** The connection now: captured before a call that may outlive it. */
export const linkVersion = (): number => version;

/** A connection began or ended: tab numbers from before it address nothing. */
export const newLink = (): void => {
  version += 1;
};

/** The tabs goals and reads are in now, each with the caller whose tab it is, or '' for one a page opened: told to an
 *  extension that starts anew, which would else give them to the next caller. */
const worked = new Map<number, string>();
export const workIn = (tabId: number, caller?: string): void => { worked.set(tabId, caller ?? worked.get(tabId) ?? ''); };
export const workOver = (tabId: number): void => { worked.delete(tabId); };
export const workedIn = (): readonly { readonly tabId: number; readonly caller: string }[] => [...worked].map(([tabId, caller]) => ({ tabId, caller }));
