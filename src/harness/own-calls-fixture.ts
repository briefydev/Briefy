import { DEFAULT_CONFIG, type Config, type OwnCallsWord } from '../core/config.js';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';
import { tempRepo } from '../workers/fixture.js';
import type { Booted, BootOptions } from './boot.js';
import type { ReviewOptions } from './review.js';

/** These fixtures exercise supervisor calls, before own calls became the default on 16 November 2026. */
export const ownCallsConfig = (repo: string, word: OwnCallsWord = 'off'): Config =>
  ({ ...DEFAULT_CONFIG, ownCalls: { [repo]: word } });

/** A disposable boot for the old call path; callers supply only the parts their case needs. */
export const bootWithoutOwnCalls = async (o: Partial<Omit<BootOptions, 'ownCalls'>> = {}): Promise<Booted> =>
  mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, ...o, ownCalls: 'off' });

/** Shared review setup for scripted rungs; a case can explicitly exercise the newer worker route. */
export const reviewFixtureOptions = (d: Pick<ReviewOptions, 'store' | 'bus' | 'repo'>, word: OwnCallsWord = 'off'): Pick<ReviewOptions, 'store' | 'bus' | 'repo' | 'config' | 'saved' | 'save'> =>
  ({ ...d, config: () => ownCallsConfig(d.repo, word), saved: 'on', save: () => Promise.resolve() });
