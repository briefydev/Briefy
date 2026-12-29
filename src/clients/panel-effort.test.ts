import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { effortOn } from './panel-effort.js';
import { modelList } from './panel-fixture.js';

afterEach(() => { setCatalog(EMPTY_CATALOG); });

const known = (efforts: readonly string[]): void => { setCatalog({ ...EMPTY_CATALOG, facts: { 'big-1': { efforts: [...efforts], fast: false }, 'gpt-b': { efforts: [...efforts], fast: false } } }); };
/** The effort of one row of the list at the project's word: the words to choose from, the marked one, the level asked, and the line. */
const at = (id: string, word: string, heard: string | null = null): readonly unknown[] => {
  const front = modelList(id).fronts.find((f) => f.id === id);
  if (front === undefined) throw new Error(`no row ${id}`);
  const e = effortOn({ front, word, heard });
  return [e.levels.map((l) => l.word).join(' '), e.on, e.asked, e.said];
};

describe('the effort of the model that answers', () => {
  it('offers the levels the model takes, and marks the one it is asked at, not one it lacks', () => {
    known(['low', 'medium', 'high']);
    expect(at('acme:big-1', 'high')).toEqual(['own low medium high', 'high', 'high', 'deeper reasoning']);
    expect(at('acme:big-1', 'max')).toEqual(['own low medium high', 'high', 'high', 'max is chosen for this project · this model is asked at high']);
    known(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(at('acme:big-1', 'max').slice(0, 3)).toEqual(['own low medium high xhigh max', 'max', 'max']);
  });

  it('offers none for a model that takes no effort, and says what the tasks are asked at', () => {
    known([]);
    expect(at('acme:big-1', 'own')).toEqual(['', 'own', undefined, 'This model takes no effort']);
    expect(at('acme:big-1', 'high')).toEqual(['', 'own', undefined, 'This model takes no effort · this project’s tasks are asked at high']);
  });

  it('says that the levels are not all known, and offers none beyond what every model takes', () => {
    expect(at('acme:cli', 'high')).toEqual(['own low medium high', 'high', 'high', 'deeper reasoning · not every level of this model is known']);
  });

  it('says what holds with none chosen: the CLI’s own level, or the one Briefy asks where it calls the model itself', () => {
    known(['low', 'medium', 'high']);
    expect(at('acme:cli', 'own').slice(1)).toEqual(['own', undefined, 'none chosen · each CLI keeps the level its own settings give']);
    expect(at('openai:gpt-b', 'own').slice(1)).toEqual(['own', undefined, 'none chosen · Briefy asks this model at medium']);
  });

  it('leaves the level to a CLI that is handed the word as it is, and gives its own sentence once it said one', () => {
    expect(at('acp:cursor', 'max')).toEqual(['own low medium high xhigh max', 'max', 'max', 'This CLI decides which of these its model takes']);
    expect(at('acp:cursor', 'max', 'Effort is high.')[3]).toBe('Effort is high.');
  });
});
