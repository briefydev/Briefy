import { afterEach, describe, expect, it, vi } from 'vitest';
import * as listed from '../providers/acp-effort.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { effortOn } from './panel-effort.js';
import { modelList } from './panel-fixture.js';

afterEach(() => { setCatalog(EMPTY_CATALOG); vi.restoreAllMocks(); });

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
    expect(at('acme:big-1', 'high')).toEqual(['own low medium high', 'high', 'high', '']);
    expect(at('acme:big-1', 'max')).toEqual(['own low medium high', 'high', 'high', 'Max is chosen for this project · this model is asked at high']);
    known(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(at('acme:big-1', 'max').slice(0, 3)).toEqual(['own low medium high xhigh max', 'max', 'max']);
  });

  it('offers none for a model that takes no effort, and says what the tasks are asked at', () => {
    known([]);
    expect(at('acme:big-1', 'own')).toEqual(['', 'own', undefined, 'This model takes no effort']);
    expect(at('acme:big-1', 'high')).toEqual(['', 'own', undefined, 'This model takes no effort · this project’s tasks are asked at high']);
  });

  it('offers none beyond what every model takes where the levels are not known', () => {
    expect(at('acme:cli', 'high')).toEqual(['own low medium high', 'high', 'high', '']);
  });

  it('says what holds with none chosen: the CLI’s own level, or the one Briefy asks where it calls the model itself', () => {
    known(['low', 'medium', 'high']);
    expect(at('acme:cli', 'own').slice(1)).toEqual(['own', undefined, 'None chosen · each CLI keeps the level its own settings give']);
    expect(at('openai:gpt-b', 'own').slice(1)).toEqual(['own', undefined, 'None chosen · Briefy asks this model at medium']);
  });

  it('leaves the level to a CLI that is handed the word as it is, and gives its own sentence once it said one', () => {
    expect(at('acp:cursor', 'max')).toEqual(['own low medium high xhigh max', 'max', 'max', 'This CLI decides which of these its model takes']);
    expect(at('acp:cursor', 'max', 'Effort is high.')[3]).toBe('Effort is high.');
  });

  it('offers what a CLI listed for its model once it has, and nothing where it listed none', () => {
    const lists = vi.spyOn(listed, 'listedOn').mockReturnValue(['low', 'high', 'ultra']);
    expect(at('acp:cursor', 'high')).toEqual(['own low high', 'high', 'high', '']);
    expect(at('acp:cursor', 'max')).toEqual(['own low high', 'own', undefined, 'Max is chosen for this project · this CLI does not offer it for its model']);
    lists.mockReturnValue([]);
    expect(at('acp:cursor', 'own', 'its own sentence')).toEqual(['', 'own', undefined, 'This CLI offers no effort for its model']);
    expect(at('acp:cursor', 'max')).toEqual(['', 'own', undefined, 'This CLI offers no effort for its model · this project’s tasks are asked at max']);
  });
});
