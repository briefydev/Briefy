// What a reviewer did not read of the change it was given: the parts it could not, and those a refused site kept from it.
import { z } from 'zod';
import { isObject } from '../core/schema.js';

export const UNREACHED_SAID = 'what of the review you could not do only because a site was refused to you: the part, and that site’s host name; listed here and not in unread';
export const unreachedSchema = z.object({ what: z.string(), site: z.string() });

/** What a reviewer says it did not read: the parts it could not, and those a refused site kept from it. */
export type Missed = { readonly unread?: readonly string[] | undefined; readonly unreached?: readonly z.infer<typeof unreachedSchema>[] | undefined };
const partsIn = (parts: readonly string[]): readonly string[] => parts.map((part) => part.replace(/\s+/gu, ' ').trim()).filter((part) => part !== '');
/** Each part of either kind, as every surface names it. */
export const missedParts = (r: Missed): readonly string[] => partsIn([...(r.unread ?? []), ...(r.unreached ?? []).map((u) => (u.site === '' ? u.what : `${u.what} (${u.site} was refused)`))]);
/** The sites it says all it missed was for; none where any part was missed for another reason. */
export const missedForSites = (r: Missed): readonly string[] => (partsIn(r.unread ?? []).length > 0 ? [] : (r.unreached ?? []).map((u) => u.site));

/** A part a refused site kept from a reviewer is never dropped for its shape: a review without it would read as one
 *  that read everything. */
const unreachedRead = (u: unknown): z.infer<typeof unreachedSchema> => {
  const said = isObject(u) ? u : { what: u };
  return { what: typeof said['what'] === 'string' ? said['what'] : 'a part it did not name', site: typeof said['site'] === 'string' ? said['site'] : '' };
};
export const withUnreached = (value: unknown): unknown => (isObject(value) && (value['unreached'] ?? null) !== null ? { ...value, unreached: [value['unreached']].flat().map(unreachedRead) } : value);
