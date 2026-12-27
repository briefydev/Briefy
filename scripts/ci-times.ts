import { testDurations } from '../src/test-near.js';

/** A line of a CI log: the job and its step, where `gh` names them, the time, and what was printed. */
const LINE = /^(?:([^\t]*)\t[^\t]*\t)?\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z (.*)$/u;
/** What `.github/workflows/ci.yml` calls each job that runs a part of the suite. Another job runs some of its files with
 *  what a part leaves out, and takes far longer over them. */
const PART = 'tests ';

/** What each test file took in its part of the suite, off a CI run's log as `gh run view --log` gives it: some releases
 *  of `gh` write a color's escape character as the two characters `^[`. */
export const ciDurations = (log: string): ReadonlyMap<string, number> =>
  testDurations(log.split('\n').flatMap((line) => {
    const [, job, printed = line] = LINE.exec(line) ?? [];
    return job === undefined || job.startsWith(PART) ? [printed.replaceAll('^[[', '\x1b[')] : [];
  }).join('\n'));
