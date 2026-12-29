// The effort as the side panel shows it for the model that answers: the levels that can be chosen, the one it is asked at,
// and one line on what holds. The choice is the project's, so its tasks take it too.
import type { PanelEffort } from '../browser/protocol.js';
import type { FrontListResult } from '../core/rpc.js';
import { asEffort, EFFORT_SAID, EFFORTS, KEY_EFFORT, levelFor, OWN_EFFORT, OWN_SAID } from '../harness/effort.js';
import { factsOf } from '../providers/catalog.js';
import { OWN_CLI_CHAT } from '../providers/index.js';
import { capabilityOf } from '../providers/models.js';

type Front = FrontListResult['fronts'][number];

const OWN = { word: OWN_EFFORT, name: 'Its own' };
const NO_LEVELS = 'This model takes no effort';
const CLI_DECIDES = 'This CLI decides which of these its model takes';

/** A CLI that is handed the word as it was chosen, and says itself which level it took. */
const fits = (f: Front): boolean => f.id.startsWith('acp:');
/** Briefy calls the model itself, so with none chosen no CLI's setting could say a level. */
const called = (f: Front): boolean => f.quota !== 'plan' || (f.id.startsWith('codex-native-thread:') && !f.id.startsWith(OWN_CLI_CHAT));
/** The levels the model takes; null where nobody has said. */
const offeredBy = (f: Front): readonly string[] | null => factsOf(f.model)?.efforts ?? (capabilityOf(f.model)?.fastestEffort === null ? [] : null);

type On = { readonly front: Front; /** The project's word, `own` for none chosen. */ readonly word: string; /** What the CLI said of its level since. */ readonly heard: string | null };

const ofCli = ({ word, heard }: On): PanelEffort => {
  const chosen = asEffort(word);
  return { levels: [OWN, ...EFFORTS.map((e) => ({ word: e, name: e }))], on: chosen ?? OWN_EFFORT, ...(chosen === null ? {} : { asked: chosen }), said: heard ?? (chosen === null ? OWN_SAID : CLI_DECIDES) };
};

export const effortOn = (o: On): PanelEffort => {
  if (fits(o.front)) return ofCli(o);
  const chosen = asEffort(o.word), offered = offeredBy(o.front), asked = levelFor(chosen ?? KEY_EFFORT, offered);
  if (asked === null) return { levels: [], on: OWN_EFFORT, said: chosen === null ? NO_LEVELS : `${NO_LEVELS} · this project’s tasks are asked at ${chosen}` };
  const levels = [OWN, ...EFFORTS.filter((e) => levelFor(e, offered) === e).map((e) => ({ word: e, name: e }))];
  if (chosen === null) return { levels, on: OWN_EFFORT, said: called(o.front) ? `none chosen · Briefy asks this model at ${asked}` : OWN_SAID };
  const means = `${EFFORT_SAID[asked]}${offered === null ? ' · not every level of this model is known' : ''}`;
  return { levels, on: asked, asked, said: chosen === asked ? means : `${chosen} is chosen for this project · this model is asked at ${asked}` };
};
