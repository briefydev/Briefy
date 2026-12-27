import { testDurations } from '../src/test-near.js';

/** What CI puts before each line: the job and its step, where `gh` names them, and the time. */
const STAMP = /^.*?\d{4}-\d\d-\d\dT[\d:.]+Z /gmu;

/** What each test file took, off a CI run's log as `gh run view --log` gives it: some releases of `gh` write a color's
 *  escape character as the two characters `^[`. */
export const ciDurations = (log: string): ReadonlyMap<string, number> => testDurations(log.replace(STAMP, '').replaceAll('^[[', '\x1b['));
