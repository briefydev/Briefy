// The effort as the side panel shows it for the model that answers: the levels that can be chosen, the one it is asked at,
// and one line where more holds than the marked level says. The choice is the project's, so its tasks take it too.
import type { PanelEffort } from '../browser/protocol.js';
import type { FrontListResult } from '../core/rpc.js';
import { asEffort, EFFORTS, KEY_EFFORT, levelFor, OWN_EFFORT, OWN_SAID } from '../harness/effort.js';
import { listedOn } from '../providers/acp-effort.js';
import { factsOf } from '../providers/catalog.js';
import { OWN_CLI_CHAT } from '../providers/index.js';
import { capabilityOf } from '../providers/models.js';
import { capital } from '../ui/doing-words.js';

type Front = FrontListResult['fronts'][number];

const named = (word: string): PanelEffort['levels'][number] => ({ word, name: capital(word) });
/** With none chosen, what runs the model picks the level. */
const OWN = { word: OWN_EFFORT, name: 'Auto' };
const NO_LEVELS = 'This model takes no effort';
const CLI_DECIDES = 'This CLI decides which of these its model takes', CLI_NONE = 'This CLI offers no effort for its model';

const tasksAt = (chosen: string | null): string => (chosen === null ? '' : ` · this project’s tasks are asked at ${chosen}`);

/** A CLI that is handed the word as it was chosen, and says itself which level it took. */
const fits = (f: Front): boolean => f.id.startsWith('acp:');
/** Briefy calls the model itself, so with none chosen no CLI's setting could say a level. */
const called = (f: Front): boolean => f.quota !== 'plan' || (f.id.startsWith('codex-native-thread:') && !f.id.startsWith(OWN_CLI_CHAT));
/** The levels the model takes; null where nobody has said. */
const offeredBy = (f: Front): readonly string[] | null => factsOf(f.model)?.efforts ?? (capabilityOf(f.model)?.fastestEffort === null ? [] : null);

type On = { readonly front: Front; /** The project's word, `own` for none chosen. */ readonly word: string; /** What the CLI said of its level since. */ readonly heard: string | null };

const ofCli = ({ front, word, heard }: On): PanelEffort => {
  const chosen = asEffort(word), listed = listedOn(front.id), levels = EFFORTS.filter((e) => listed?.includes(e) !== false);
  if (levels.length === 0) return { levels: [], on: OWN_EFFORT, said: `${CLI_NONE}${tasksAt(chosen)}` };
  const offers = [OWN, ...levels.map(named)];
  if (chosen === null) return { levels: offers, on: OWN_EFFORT, said: heard ?? capital(OWN_SAID) };
  return levels.includes(chosen)
    ? { levels: offers, on: chosen, asked: chosen, said: heard ?? (listed === undefined ? CLI_DECIDES : '') }
    : { levels: offers, on: OWN_EFFORT, said: heard ?? `${capital(chosen)} is chosen for this project · this CLI does not offer it for its model` };
};

export const effortOn = (o: On): PanelEffort => {
  if (fits(o.front)) return ofCli(o);
  const chosen = asEffort(o.word), offered = offeredBy(o.front), asked = levelFor(chosen ?? KEY_EFFORT, offered);
  if (asked === null) return { levels: [], on: OWN_EFFORT, said: `${NO_LEVELS}${tasksAt(chosen)}` };
  const levels = [OWN, ...EFFORTS.filter((e) => levelFor(e, offered) === e).map(named)];
  if (chosen === null) return { levels, on: OWN_EFFORT, said: called(o.front) ? `None chosen · Briefy asks this model at ${asked}` : capital(OWN_SAID) };
  return { levels, on: asked, asked, said: chosen === asked ? '' : `${capital(chosen)} is chosen for this project · this model is asked at ${asked}` };
};
