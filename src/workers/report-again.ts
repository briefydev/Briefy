// **A report read with a field missing or wrong is asked for once more, and nothing it did say is lost**: what the
// reader could not use is named to the worker, and its second report is laid over the first.
import { droppedNote, NO_SUMMARY } from './report-salvage.js';
import type { Report } from './report.js';

const paragraphs = (r: Report): readonly string[] => (r.notes ?? '').split('\n\n');

/** The fields the reader could not use, each with why, or '' where it used them all. */
export const faultsIn = (r: Report): string => (r.dropped ?? []).join('; ');

/** What the worker is asked. The whole report again, so one that arrives after a restart stands alone. */
export const reportAgain = (faults: string): string =>
  `Your report was read, but part of it could not be used:\n${faults}\nYour work stands: change no files. Send the whole report again with that put right. What you leave out is taken from the report you sent.`;

const said = (value: unknown): boolean => value !== undefined && value !== null && value !== '' && value !== NO_SUMMARY && !(Array.isArray(value) && value.length === 0);

/** The first report with everything the second one says laid over it. A findings list is taken whole or not at all, and
 *  a file keeps its first note where the second gives none. */
export const mended = (first: Report, again: Report): Report => {
  const reviewed = again.findingsSourceValid === false ? first : again;
  const own = (r: Report): readonly string[] => paragraphs(r).filter((p) => p !== '' && p !== droppedNote(r.dropped));
  const notes = [...(own(again).length === 0 ? own(first) : own(again)), droppedNote(again.dropped)].filter((p) => p !== '').join('\n\n');
  const over: Partial<Report> = Object.fromEntries(Object.entries(again).filter(([, value]) => said(value)));
  const whole: Report = {
    ...first, ...over, notes,
    changes: again.changes.length === 0 ? first.changes : again.changes.map((c) => ({ ...c, note: c.note === '' ? first.changes.find((was) => was.path === c.path)?.note ?? '' : c.note })),
    findings: reviewed.findings,
  };
  if (reviewed.findingsSourceValid === undefined) delete whole.findingsSourceValid;
  if (again.dropped === undefined) delete whole.dropped;
  return whole;
};
