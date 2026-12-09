// "Run it on the phone and test it" (T22's run-mode wiring, D9): a `run` task whose worker put an app on the
// simulator or the emulator — a `simctl launch`, an `am start`, an Expo "Opening on iOS" line, read off the
// worker's own output as it comes — is checked on that app when its worker reports: the daemon drives a goal
// in it, the brief as a test. What comes back is findings, each a check of the verification the report goes
// through, a failed one said and never a refusal (D9: a failed check is a finding, not a failure); no app put
// on a phone is said the same way, once, and only when the brief asked for a test. The same rule as the
// browser's (`browse-run.ts`), on other hands.
import type { DeviceGoals } from '../device/goals.js';
import type { Check } from './verify.js';

const TESTS = /\b(test|tests|check|checks|verify)\b/iu;
const WARNING = 'warning: ';
const PHONE = /\b(phone|simulator|emulator|ios|android|iphone|pixel)\b/iu;

/** A run task that asks for a test: what its brief says. The phone's checks run when an app was put on one;
 *  a brief that names the phone and put nothing on it is told so. */
export const wantsTest = (brief: string): boolean => TESTS.test(brief);

const said = (fault: string, name = 'device'): Check => ({ name, ok: true, warning: true, evidence: `${WARNING}${fault}` });

export type DeviceRun = { readonly goals: DeviceGoals | null; readonly brief: string; readonly app: string | null };

/** The phone's checks for a run task's report: one per finding, or one line saying why none was made. */
export const deviceRun = async (o: DeviceRun): Promise<readonly Check[]> => {
  if (!wantsTest(o.brief)) return [];
  if (o.app === null) return PHONE.test(o.brief) ? [said('the worker put no app on a simulator or an emulator — nothing was checked on the phone')] : [];
  if (o.goals === null) return [said('this task holds no phone — the app was not checked on it')];
  const done = await o.goals.do(`test the app on the phone: ${o.brief}`, o.app);
  if (!done.ok) return [said(done.error)];
  return done.value.findings.map((f) => (f.ok ? { name: `device: ${f.check}`, ok: true, evidence: 'holds' } : said(f.why ?? done.value.line, `device: ${f.check}`)));
};
