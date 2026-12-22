// How a test outside `src/providers` names two rungs of the priced table: a vendor's word may not be written in a
// tracked file anywhere else, so it reads the table.
import { isModelId, MODELS, type ModelId } from './models.js';

/** Every priced model id, cheapest output first. */
export const pricedIds = (): readonly ModelId[] =>
  Object.keys(MODELS)
    .filter(isModelId)
    .sort((a, b) => MODELS[a].usdPerMTok.output - MODELS[b].usdPerMTok.output);
