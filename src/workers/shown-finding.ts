// A reviewer's words as every surface shows them: on the bus, on screen and in a fix brief.
import { seenText } from '../core/seen-text.js';
import { secretsHidden } from '../providers/keys.js';

const shown = (text: string): string => secretsHidden(seenText(text));

/** A finding with no secret in its words, and no character that is not seen (`core/seen-text.ts`). */
export const shownWhole = <F extends { readonly claim: string; readonly effect?: string | undefined }>(f: F): F => ({ ...f, claim: shown(f.claim), ...(f.effect === undefined ? {} : { effect: shown(f.effect) }) });
