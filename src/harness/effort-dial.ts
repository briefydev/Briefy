// Where a folder's effort dial is kept and moved (the owner, 2026-09-25), beside `boot.ts` rather than in it: the word
// is read from the config by folder like the permission dial, and the first `low` asks the fast-mode question — the
// owner's money, billed to usage credits and never to the plan — once, for every repo.
import type { Config } from '../core/config.js';
import type { Asker } from './ask.js';
import { fastQuestion } from '../providers/fast-mode.js';
import { asEffort, effortLine, FAST_ASK, FAST_NO, FAST_YES, wantsFast, type Effort } from './effort.js';

export type { Effort } from './effort.js';

/** Whether a spawn goes in fast mode now: the dial at `low` and the owner's one yes. */
export const fastOn = (config: Config, e: Effort | null): boolean => wantsFast(e, config.fastMode);

/** The effort you chose in this folder (`config.efforts`), keyed like the dial; null where you chose none. */
export const effortOf = (config: Config, folder: string): Effort | null => asEffort(config.efforts[folder] ?? '');

type DialDeps = {
  readonly folder: string;
  readonly asker: Asker;
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  /** Where the word is held live, so every leg reads the new one from its next start. */
  readonly set: (e: Effort | null) => void;
};

/** Your choice, or null for none here. Unattended callers can leave the optional fast-mode choice for the owner, without changing its saved answer. */
export const effortSetter =
  (d: DialDeps) =>
  async (e: Effort | null, options?: { readonly askFast?: boolean }): Promise<string> => {
    d.set(e);
    // No choice is no key: the folder reads as never chosen again.
    const others = Object.fromEntries(Object.entries(d.config().efforts).filter(([folder]) => folder !== d.folder));
    await d.save({ efforts: e === null ? others : { ...others, [d.folder]: e } });
    if (e !== 'low' || d.config().fastMode !== '' || options?.askFast === false) return effortLine(e);
    const said = await d.asker.ask(fastQuestion(), [FAST_YES, FAST_NO], { kind: 'question' });
    if (said !== FAST_YES && said !== FAST_NO) return `${effortLine(e)} · fast mode not decided`;
    await d.save({ fastMode: said });
    return `${effortLine(e)} · fast mode ${said === FAST_YES ? 'on at low' : 'off'}`;
  };

/** `/effort fast ask|yes|no` (the settings dialog, 2026-10-01): the card's one answer changed afterwards, or put back to
 *  `ask` so the card asks again the next time a folder goes to `low`. It had no way back at all: a yes given once was a
 *  yes for good. Written through the live config's `save`, as the card's own answer is, so the next spawn reads it. */
export const fastSetter =
  (d: Pick<DialDeps, 'save'>) =>
  async (word: string): Promise<string> => {
    await d.save({ fastMode: word === FAST_ASK ? '' : word });
    if (word === FAST_ASK) return 'fast mode: asked again the next time a repo goes to low';
    return `fast mode ${word === FAST_YES ? 'on at low — billed to usage credits, not the plan' : 'off'}`;
  };
