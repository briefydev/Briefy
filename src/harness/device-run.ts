// A run task whose worker put an app on the simulator or the emulator (`workers/app-launched.ts`, read off its own
// output) is checked in that app when it reports: the daemon drives a goal there, the brief as a test. The worker's
// launch is what starts the check, never the brief's words. A failed finding is a warning, never a refusal (D9).
import type { DeviceGoals } from '../device/goals.js';
import type { Check } from './verify.js';

const WARNING = 'warning: ';

const said = (fault: string, name = 'device'): Check => ({ name, ok: true, warning: true, evidence: `${WARNING}${fault}` });

export type DeviceRun = { readonly goals: DeviceGoals | null; readonly brief: string; readonly app: string | null };

/** The phone's checks for a run task's report: one per finding, or one line saying why none was made. */
export const deviceRun = async (o: DeviceRun): Promise<readonly Check[]> => {
  if (o.app === null) return [];
  if (o.goals === null) return [said('this task holds no phone — the app was not checked on it')];
  const done = await o.goals.do(`test the app on the phone: ${o.brief}`, o.app);
  if (!done.ok) return [said(done.error)];
  return done.value.findings.map((f) => (f.ok ? { name: `device: ${f.check}`, ok: true, evidence: 'holds' } : said(f.why ?? done.value.line, `device: ${f.check}`)));
};
