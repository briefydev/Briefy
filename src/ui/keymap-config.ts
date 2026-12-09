// Remappable keys (§12 phase 0). `~/.briefy/keys.json` is `{ "^G": "edit-plan", "^B": "board" }`: a chord on the
// left, the name of an action on the right. Two things make it safe rather than a foot-gun —
//  · a **precedence table**. Three chords mean two things each in the design (`Shift+Tab` cycles the dial and
//    approves a card with feedback; `^G` opens the plan and, in review, a hunk; `^B` is the board and, one day,
//    background). Which one wins is decided here, by focus, and written down rather than left to whichever
//    handler happened to run first.
//  · a clash is refused **loudly**. A config that binds one chord twice, or names an action that does not exist,
//    comes back as an error the client shows — never as a key that silently does nothing.
import { z } from 'zod';
import { parsed } from '../core/json.js';
import { KEY } from './keys.js';

/** Every action a chord may be bound to. The name is the contract with `keys.json`, so it is stable. */
const ACTIONS = ['layout', 'transcript', 'agents', 'edit-plan', 'review', 'deck', 'interrupt', 'quit', 'leave'] as const;
export type Action = (typeof ACTIONS)[number];

/** Where a chord is pressed decides which of its meanings applies. Earlier in this list wins. */
export type Where = 'card' | 'review' | 'agents' | 'input' | 'always';
const PRECEDENCE: readonly Where[] = ['card', 'review', 'agents', 'input', 'always'];

/** The design's own collisions, resolved: the same chord, two meanings, and the focus that decides. */
export const MEANINGS: readonly { readonly chord: string; readonly where: Where; readonly action: Action; readonly note: string }[] = [
  { chord: 'Shift+Tab', where: 'card', action: 'edit-plan', note: 'a card is up: approve it with what you typed' },
  { chord: 'Shift+Tab', where: 'always', action: 'layout', note: 'no card: cycle the permission dial' },
  { chord: '^G', where: 'review', action: 'review', note: 'reviewing: edit this hunk yourself' },
  { chord: '^G', where: 'always', action: 'edit-plan', note: 'otherwise: open the plan waiting for you' },
];

const configSchema = z.record(z.string(), z.enum(ACTIONS));
type KeyConfig = Readonly<Record<string, Action>>;

/** Which meaning of a chord applies here: the first row whose `where` matches, in precedence order. */
export const meaningOf = (chord: string, where: Where): Action | null => {
  const rows = MEANINGS.filter((m) => m.chord === chord);
  const ranked = [...rows].sort((a, b) => PRECEDENCE.indexOf(a.where) - PRECEDENCE.indexOf(b.where));
  return ranked.find((m) => m.where === where)?.action ?? ranked.find((m) => m.where === 'always')?.action ?? null;
};

export type Parsed = { readonly config: KeyConfig; readonly problems: readonly string[] };

/** A config, or every reason it cannot be used. Never a half-applied map: one bad line and the defaults stand. */
export const parseKeys = (text: string): Parsed => {
  const json: unknown = parsed(text);
  if (json === null) return { config: {}, problems: ['keys.json is not valid JSON — the built-in keys are in use'] };
  const shaped = configSchema.safeParse(json);
  if (!shaped.success) {
    const named = shaped.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    return { config: {}, problems: [`keys.json binds something Briefy has no action for (${ACTIONS.join(' · ')}): ${named.join('; ')}`] };
  }
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const [chord, action] of Object.entries(shaped.data)) {
    const already = seen.get(chord.toLowerCase());
    if (already === undefined) seen.set(chord.toLowerCase(), action);
    else clashes.push(`${chord} is bound twice: ${already} and ${action}`);
  }
  return clashes.length > 0 ? { config: {}, problems: clashes } : { config: shaped.data, problems: [] };
};

/** The letter whose ctrl chord gives a terminal's keys back — a worker's or a room's — where nothing rebinds it. */
export const LEAVE = 'q';
/** Ctrl chords a terminal sends as a key of its own: ^H is backspace, ^I tab, ^J and ^M enter. */
const SENT_AS_KEYS = new Set(['h', 'i', 'j', 'm']);

/** `keys.json`'s text as the client takes it at start, null where there is none: the leave key — `"^E": "leave"`
 *  (rooms P1b, task row 4: `^Q` can be rebound, for a program of yours that needs it) — and every reason a line of
 *  it was not taken, to be said. Leave is a ctrl chord on a letter the terminal sends as itself, or `^Q` stays. */
export const keysFrom = (text: string | null): { readonly leave: string; readonly problems: readonly string[] } => {
  if (text === null) return { leave: LEAVE, problems: [] };
  const p = parseKeys(text);
  const chord = Object.entries(p.config).find(([, action]) => action === 'leave')?.[0];
  if (chord === undefined) return { leave: LEAVE, problems: p.problems };
  const letter = /^(?:\^|ctrl\+)([a-z])$/iu.exec(chord)?.[1]?.toLowerCase() ?? '';
  if (letter !== '' && !SENT_AS_KEYS.has(letter)) return { leave: letter, problems: p.problems };
  return { leave: LEAVE, problems: [...p.problems, `keys.json: leave is a ctrl chord on a letter (not ^H ^I ^J ^M) — ${chord} is not, so ${KEY.detach} leaves`] };
};
