// What a goal's checks came to, across its plans. Every miss is kept as a finding; what is decided here is which of
// them still count when the goal ends: one that was only the page's lateness is answered by the same check holding,
// and one of a plan since replaced gives way to a validator that passed the final screen.
import type { Finding } from './drive.js';
import { actsOnPage } from './heal.js';
import type { PlanStep } from './plan.js';

type Goal = { findings: Finding[]; readonly ran: readonly PlanStep[] };
export type Checks = {
  readonly missed: (finding: Finding) => void;
  readonly held: (checks: readonly string[]) => void;
  /** Another plan takes over: the misses so far are the replaced one's. */
  readonly replanned: () => void;
  /** The findings that count once the goal is judged, and the replaced plans' misses set aside for it. */
  readonly counted: (judged: Finding | null) => { readonly findings: readonly Finding[]; readonly aside: readonly Finding[] };
};

export const checksOf = (s: Goal, where: () => string): Checks => {
  const misses = new Map<Finding, { readonly ran: number; readonly where: string }>();
  let replaced: ReadonlySet<Finding> = new Set();
  /** The same place, and nothing done to it since: after an act, the same words can be about something else. */
  const late = (f: Finding): boolean => {
    const at = misses.get(f);
    return at?.where === where() && !s.ran.slice(at.ran).some(actsOnPage);
  };
  return {
    missed: (finding) => { s.findings.push(finding); misses.set(finding, { ran: s.ran.length, where: where() }); },
    held: (checks) => { s.findings = [...s.findings.filter((f) => !checks.includes(f.check) || !late(f)), ...checks.map((check) => ({ check, ok: true }))]; },
    replanned: () => { replaced = new Set(misses.keys()); },
    counted: (judged) => {
      const aside = judged?.ok === true ? s.findings.filter((f) => replaced.has(f)) : [];
      return { findings: [...s.findings.filter((f) => !aside.includes(f)), ...(judged === null ? [] : [judged])], aside };
    },
  };
};
