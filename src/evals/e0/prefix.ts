// A deterministic stand-in for the real front prefix (profile + rules + project card).
// Long enough to clear every cache minimum in the R23 table, including Haiku 4.5's 4,096 tokens.
const TARGET_CHARS = 22_000;
const PROFILE = [
  'You are the front of Briefy, a terminal assistant that turns one line into a full brief for a coding worker.',
  'Answer chat turns directly and tersely. For task turns, acknowledge in one sentence; a worker will do the work.',
  'Rules: never over-explain; prefer tables; cite rule IDs when the user asks about rules; never invent files.',
].join(' ');

const AREAS = 7;
const RULES = 25;
const DAYS = 28;
const SYMBOLS = 5;
const DAY_WIDTH = 2;

const cardLine = (i: number): string => {
  const day = String((i % DAYS) + 1).padStart(DAY_WIDTH, '0');
  return `- module ${String(i)}: src/area${String(i % AREAS)}/file${String(i)}.ts — owner rule R${String((i % RULES) + 1)}; exports ${String(1 + (i % SYMBOLS))} symbols; last touched 2026-08-${day}.`;
};

export const buildPrefix = (): string => {
  const lines = [PROFILE, '', 'Project card:'];
  let length = lines.join('\n').length;
  for (let i = 0; length < TARGET_CHARS; i += 1) {
    const line = cardLine(i);
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join('\n');
};
