// What the runs of the real builds show, as the table in the workflow's summary: which entry a build failed without, and
// in which words. A build that failed for another reason proves nothing of the entry, and the table says so.
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { ENTRIES, systemOf, type Entry, type Run } from './cases.js';

const askedSchema = z.object({ host: z.string(), port: z.number(), may: z.boolean() });
const saidSchema = z.object({ entry: z.string(), line: z.string() });
const endedSchema = z.object({ step: z.string(), by: z.enum(['worker', 'check', 'landing', 'chat', 'task of the same goal', 'task of no goal']), ok: z.boolean(), why: z.string(), asked: z.array(askedSchema), tail: z.string(), /** Each line of the whole output that could be an entry's refusal. */ said: z.array(saidSchema) });
/** What one run leaves for the report. */
export const outcomeSchema = z.object({ case: z.string(), side: z.enum(['with', 'without']), left: z.string(), on: z.enum(['linux', 'macos']), steps: z.array(endedSchema) });
export type Asked = z.infer<typeof askedSchema>;
export type Ended = z.infer<typeof endedSchema>;
export type Outcome = z.infer<typeof outcomeSchema>;

const passed = (o: Outcome): boolean => o.steps.length > 0 && o.steps.every((s) => s.ok);
export const covers = (site: string, host: string): boolean => host === site || host.endsWith(`.${site}`);
/** A line without what differs from one run to the next: temporary paths, and every word with a digit in it, such as a time,
 *  a process id or a version. */
const plain = (line: string): string => line.trim()
  .replace(/[^\s'"`]*\/(?:tmp|_temp|var\/folders)\/[^\s'"`:]*/gu, '<temporary>')
  .replace(/\w*\d\w*/gu, '#').replace(/#(?:[\s.:,+-]*#)+/gu, '#');
/** The lines of a step's whole output that hold the refusal of an entry of its case, each once: also a run that passes
 *  keeps them, since a line it prints as well is no refusal. */
export const saidIn = (id: string, text: string, home: string): z.infer<typeof saidSchema>[] => {
  const lines = [...new Map(stripVTControlCharacters(text).split(/[\r\n]+/u).map((line) => [plain(line), line.trim()] as const))];
  return ENTRIES.filter((e) => e.case === id).flatMap((e) => {
    const refusals = (e.refusal ?? []).map((words) => plain(words.replace('~', home)));
    return lines.filter(([as]) => refusals.some((words) => as.includes(words))).map(([, line]) => ({ entry: e.name, line }));
  });
};
/** How a failed run shows this entry was missing, or null where it failed for something else. `whole` is the case's run with
 *  nothing left out: where it is missing or red it proves nothing, and a line it printed too is no refusal. */
const refusalIn = (e: Entry, o: Outcome, whole: Outcome | undefined): string | null => {
  if (whole === undefined || !passed(whole)) return null;
  const failed = o.steps.filter((s) => !s.ok);
  const named = e.kind === 'host' ? e.name : e.asks, site = named === undefined ? undefined : failed.flatMap((s) => s.asked).find((a) => !a.may && covers(named, a.host));
  if (site !== undefined) return `refused ${site.host}:${String(site.port)}`;
  const linesOf = (steps: readonly Ended[]): readonly string[] => steps.flatMap((s) => s.said).filter((s) => s.entry === e.name).map((s) => s.line);
  const ordinary = new Set(linesOf(whole.steps).map(plain));
  return linesOf(failed).find((line) => !ordinary.has(plain(line))) ?? null;
};
const shown = (e: Entry, o: Outcome | undefined, whole: Outcome | undefined): string => {
  if (o === undefined) return 'not run';
  if (passed(o)) return 'passes';
  const refusal = refusalIn(e, o, whole);
  return refusal === null ? 'fails, not proven' : `fails: \`${refusal.replaceAll('|', '\\|').replaceAll('`', '\'')}\``;
};
const KINDS: Readonly<Record<Entry['kind'], string>> = { host: 'site', set: 'set by Briefy', named: 'the user’s own', rule: 'sandbox rule' };
const HOW_READ = 'A site no build asked for comes out of the list, and so does an entry without which its build passes. For a variable of the user’s own a pass says little: these machines keep their tools where a tool looks by itself. “Not proven” is a build that failed without the entry’s own refusal, or whose run with nothing left out is missing or red. A build that is red for a reason of its own is repaired in its project, not by a longer list.';
const cells = (row: readonly string[]): string => `| ${row.join(' | ')} |`;

/** The whole report: each run, each entry, and each site a build asked for. */
export const reportOf = (outcomes: readonly Outcome[]): string => {
  const run = (e: Entry, side: Run['side'], left: string): Outcome | undefined => outcomes.find((o) => o.case === e.case && o.on === systemOf(e) && o.side === side && o.left === left);
  const whole = outcomes.filter((o) => o.side === 'with' && o.left === '');
  const askedBy = (e: Entry): string => e.kind !== 'host' ? '' : [...new Set(whole.filter((o) => o.steps.some((s) => s.asked.some((a) => covers(e.name, a.host)))).map((o) => o.case))].join(', ') || 'no case';
  const sites = [...new Set(whole.flatMap((o) => o.steps.flatMap((s) => s.asked.map((a) => cells([o.case, o.on, `${a.host}:${String(a.port)}`, a.may ? 'let through' : 'asked on a card'])))))].sort();
  return [
    '## Runs', '', cells(['case', 'system', 'side', 'left out', 'result']), cells(['---', '---', '---', '---', '---']),
    ...outcomes.map((o) => cells([o.case, o.on, o.side, o.left, passed(o) ? 'passes' : o.steps.filter((s) => !s.ok).map((s) => `${s.step} (${s.by}): ${s.why}`).join('; ') || 'did not start'])),
    '', '## Entries', '', HOW_READ, '', cells(['entry', 'kind', 'case', 'system', 'asked by', 'with', 'without the change', 'without the entry']), cells(['---', '---', '---', '---', '---', '---', '---', '---']),
    ...ENTRIES.map((e) => {
      const base = run(e, 'with', '');
      return cells([e.name, KINDS[e.kind], e.case, systemOf(e), askedBy(e), shown(e, base, base), shown(e, run(e, 'without', ''), base), e.kind === 'rule' ? 'by side only' : shown(e, run(e, 'with', e.name), base)]);
    }),
    '', '## Sites', '', cells(['case', 'system', 'site', 'answer']), cells(['---', '---', '---', '---']), ...sites, '',
  ].join('\n');
};
