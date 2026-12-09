// Deleting what the hosted relay keeps of a Mac (2026-11-24): its claim, two hashes with no end of their own. A person may
// ask for it (the phone app's privacy policy), and only whoever runs the relay does it, with the Worker's secret
// `ERASE_KEY`: `POST /erase/<daemon id>`, `authorization: Bearer <ERASE_KEY>`. Unset, as on `briefy relay` and on a relay
// you deploy yourself, there is no such path. A Mac that still dials claims its id again: it is unpaired first.
import { tokenHash } from '../core/relay.js';
import { attempt } from '../core/result.js';

/** The path the Worker sends its object, which no public path reaches: the Worker forwards relay paths alone. */
export const ERASE = '/erase';

/** The daemon id a request erases, or null where it is no such path or does not carry the key. Both keys are hashed
 *  before they are compared, so how long it takes says nothing of the secret. */
export const erasedId = async (secret: string | undefined, method: string, path: string, authorization: string | null): Promise<string | null> => {
  const id = /^\/erase\/([^/?]+)$/u.exec(path)?.[1];
  if (id === undefined || method !== 'POST' || secret === undefined || secret === '' || authorization === null) return null;
  if (!authorization.startsWith('Bearer ')) return null;
  const bearer = authorization.slice('Bearer '.length);
  if ((await tokenHash(bearer)) !== (await tokenHash(secret))) return null;
  const read = attempt(() => decodeURIComponent(id));
  return read.ok ? read.value : null;
};
