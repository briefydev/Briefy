// `/key` (task row 109): your own API key for a model vendor — said, pasted on a card that echoes dots, switched off and on,
// forgotten. Every word a vendor is named by travels from `providers/keys.ts` (R18); the work is the key door's (`key-door.ts`).
// A phone never reaches it (`core/relay.ts RELAY_COMMANDS`): a key is pasted at the terminal.
import { orError, type Result } from '../core/result.js';
import { goalYes, KEYS, keyVendorOf, specOf, type KeyRow, type KeySpec } from '../providers/keys.js';
import { NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import type { KeyDoor, KeySwitch } from './key-door.js';

const SWITCHES: readonly KeySwitch[] = ['off', 'on'];
const CANCELLED = new Set(['', NO_CLIENT, UNASKED, WITHDRAWN]);
const asSwitch = (word: string): KeySwitch | null => SWITCHES.find((s) => s === word) ?? null;

const usage = (): string => `usage: /key · /key <${KEYS.map((k) => k.words[0] ?? k.vendor).join('|')}> opens a hidden box for the key, never typed on the line · /key [<vendor>] off|on · /key <vendor> forget · /key <vendor> ask`;

const rowSaid = (row: KeyRow, spec: KeySpec): string => {
  const word = spec.words[0] ?? spec.vendor;
  if (row.state === 'none') return `${row.name}: none — /key ${word} opens a hidden box for one, checked and kept sealed · make one at ${spec.make}`;
  const from = row.source === 'env' ? `your shell's ${spec.env}` : 'sealed in Briefy';
  if (row.state === 'off') return `${row.name}: off (${from}) — every role on it is on your plan · /key ${word} on brings them back`;
  if (row.refused === true) return `${row.name}: on (${from}) — but its vendor refused it at the last check: /key ${word} opens a hidden box for a new one, made at ${spec.make}`;
  return `${row.name}: on (${from}) — its models are the api key rows in /model · /key ${word} off puts every role on it back on your plan${row.source === 'sealed' ? ` · /key ${word} forget deletes it` : ''}${row.goals === true ? ` · browser goals: allowed, /key ${word} ask asks you again` : ''}`;
};

/** Each key, where it comes from and what turns it — never the key. */
const keysSaid = (rows: readonly KeyRow[]): string => rows.map((row) => rowSaid(row, specOf(row.vendor))).join('\n');

/** The vendors that hold a key to switch: none is not one. */
const held = (door: KeyDoor, specs: readonly KeySpec[]): readonly KeySpec[] => specs.filter((spec) => door.rows().find((r) => r.vendor === spec.vendor)?.state !== 'none');

const turned = async (door: KeyDoor, specs: readonly KeySpec[], to: KeySwitch): Promise<string> => {
  const some = held(door, specs);
  if (some.length === 0) return `no API key here to switch ${to} — ${usage()}`;
  return door.turn(some, to);
};

/** The chat, as `/key` reaches it: its models, and the move to one (`front.ts`). */
type Chat = { readonly list: () => readonly { readonly id: string; readonly model: string; readonly short: string; readonly selected: boolean }[]; readonly select: (id: string) => Promise<Result<string, string>> };
type KeyOptions = { readonly asker: Pick<Asker, 'ask'>; readonly front?: Chat; /** The row this repo chose for its chat beside the installed CLIs, or undefined: none chosen. */ readonly chosen?: () => string | undefined };

/** The one question after a key works, since when to use the key or the plan is the user's choice: your answer
 *  is the move, and no answer moves nothing. */
const OWN_WORK = 'Briefy’s own work: chat and tasks';
const NOT_YET = 'Nothing yet — I’ll pick in /model';

/** The key's rows in the chat's list, and the one a move goes to: the model the chat is on now, else the first. */
const rowsOn = (front: Chat | undefined, spec: KeySpec): { readonly rows: ReturnType<Chat['list']>; readonly to: ReturnType<Chat['list']>[number] | undefined } => {
  const rows = front?.list().filter((f) => f.id.startsWith(`${spec.family}:`)) ?? [];
  const now = front?.list().find((f) => f.selected);
  return { rows, to: rows.find((f) => f.model === now?.model) ?? rows[0] };
};

/** **The chat this repo chose on this key goes back to it as the key lands** (`front-refit.ts exactFit`): asked "use it
 *  for?" and answered "nothing yet", it read `nothing moved` over a chat that had moved (2026-11-27). So it is not asked. */
const chosenOn = (o: KeyOptions, spec: KeySpec): boolean => o.chosen?.()?.startsWith(`${spec.family}:`) === true;

/** Your key kept: asked what it is for, and the chat moved onto it if you say — the model you are on, on your key, where the
 *  key offers it. Tasks follow the chat (`roles.ts`), so one move is the whole of it. */
const useFor = async (o: KeyOptions, spec: KeySpec, kept: string): Promise<string> => {
  const { rows, to } = rowsOn(o.front, spec);
  if (o.front === undefined || to === undefined) return kept;
  if (chosenOn(o, spec)) return `${kept} · this repo’s chat was chosen on it, and runs on it again — /model changes it`;
  const answer = await o.asker.ask(`${spec.name} works · ${String(rows.length)} models. Use it for:`, [OWN_WORK, NOT_YET], { kind: 'question' });
  if (answer !== OWN_WORK) return `${spec.name} kept · nothing moved — pick it any time in /model`;
  const moved = await o.front.select(to.id);
  return moved.ok ? `Briefy’s work now runs on your ${spec.name} · ${to.short === '' ? to.model : to.short} · /model changes it` : moved.error;
};

/** One vendor's words: switched, forgotten, or a key pasted on the card. */
const oneKey = async (o: KeyOptions, door: KeyDoor, spec: KeySpec, word: string): Promise<string> => {
  const to = asSwitch(word);
  if (to !== null) return turned(door, [spec], to);
  if (word === 'forget') return orError(door.forget(spec));
  if (word === 'ask') return goalYes.takeBack(spec.vendor) ? `${spec.name}: Briefy asks you before the next browser goal on it` : `${spec.name}: browser goals have no yes to take back`;
  if (word !== '' && word !== 'pick') return usage();
  return pasteKey(o, door, spec, { picker: word === 'pick' });
};

/** A picker stays underneath: a rejected key must explain itself on the card, not behind that picker. */
const pasteKey = async (o: KeyOptions, door: KeyDoor, spec: KeySpec, where: { readonly picker: boolean }): Promise<string> => {
  let problem = '';
  for (;;) {
    const prompt = `Paste your ${spec.name}\nMake one at ${spec.make} · stays on this machine`;
    const key = await o.asker.ask(problem === '' ? prompt : `${problem}\n${prompt}`, [], { kind: 'question', secret: true });
    if (CANCELLED.has(key.trim())) return `${spec.name}: cancelled — nothing changed`;
    const kept = await door.keep(spec, key);
    if (kept.ok) return where.picker ? kept.value : useFor(o, spec, kept.value);
    if (!where.picker) return kept.error;
    problem = kept.error;
  }
};

export const keySaid = async (o: KeyOptions & { readonly keys?: KeyDoor }, rest: readonly string[]): Promise<string> => {
  const door = o.keys;
  if (door === undefined) return 'API keys are the daemon’s to keep — this boot holds none';
  const [first = '', second = '', ...more] = rest.map((w) => w.toLowerCase());
  if (first === '') return keysSaid(door.rows());
  const all = asSwitch(first);
  if (all !== null && second === '') return turned(door, KEYS, all);
  const spec = keyVendorOf(first);
  return spec === null || more.length > 0 ? usage() : oneKey(o, door, spec, second);
};
