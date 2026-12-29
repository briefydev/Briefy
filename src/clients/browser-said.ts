// `/browser` in words (T11, T44): the daemon's one link and its one picker said as a line — whether the paired
// browser is on, what stands beside it, and which door a goal runs through now — and the picker's verbs.
import { browserBackends, KEPT_DOORS, type Backends, type Door } from '../browser/backend.js';
import { orError } from '../core/result.js';
import { browserLink } from './browser.js';
import { browserLine } from './browser-line.js';
import { reloadSaid } from './browser-reload.js';

const isDoor = (w: string | undefined): w is Door => w !== undefined && KEPT_DOORS.some((d) => d === w);

/** `/browser [pair|reload|open|close|always <extension|door|own|off>]`, answered from the daemon's one link and its one
 *  picker (T11, T44). */
/** `/browser always <word>`: kept, or the usage line. */
const alwaysSaid = (backends: Backends, word: string | undefined): Promise<string> => {
  if (isDoor(word)) return backends.always(word);
  return word === 'off' ? backends.always('') : Promise.resolve(`browser: /browser always ${KEPT_DOORS.join('|')}|off`);
};
const NO_PICKER = 'browser: no own Chrome in this process';
/** The picker's verbs: `open`, `close`, `always`. */
const pickerSaid = async (backends: Backends, rest: readonly string[]): Promise<string> => {
  if (rest[0] === 'open') return orError(await backends.open());
  return rest[0] === 'close' ? backends.close() : alwaysSaid(backends, rest[1]);
};
const PICKS = ['open', 'close', 'always'];
export const browserSaid = async (rest: readonly string[], o: { readonly typed?: boolean | undefined } = {}): Promise<string> => {
  const link = browserLink();
  const backends = browserBackends();
  if (PICKS.some((w) => w === rest[0])) return backends === null ? NO_PICKER : pickerSaid(backends, rest);
  if (link === null) return 'browser: no link in this process';
  if (rest[0] === 'reload') return reloadSaid({ link, typed: o.typed === true });
  return rest[0] === 'pair' ? orError(await link.pair()) : browserLine(link.status(), backends?.kept() ?? '');
};
