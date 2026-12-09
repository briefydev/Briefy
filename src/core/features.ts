// The features a person can turn off (`/settings films|phone|files on|off`, kept in the config's `off`): the film a
// pull request carries, the phone's link, and the files a task or a chat line makes, kept and measured. Each is on
// until its word is in the list, and each is checked once, where it starts (`config.ts featureOn`, `featureOff`).
// Only the words live here, so a client reads them without the config's own imports.
export const FEATURES = ['films', 'phone', 'files'] as const;
export type Feature = (typeof FEATURES)[number];

export const isFeature = (word: string | undefined): word is Feature => FEATURES.some((f) => f === word);

/** Each feature as a sentence names it. */
export const FEATURE_NAMES: Readonly<Record<Feature, string>> = { films: 'PR films', phone: 'the phone link', files: 'made files' };

/** A settings line that turns a feature on or off: `films off`, `phone on`. */
export const featureWord = (word: string): boolean => {
  const [name, how, ...more] = word.split(/\s+/u);
  return isFeature(name) && (how === 'on' || how === 'off') && more.length === 0;
};
