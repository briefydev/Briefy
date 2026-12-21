// The features a person can turn off (`/settings phone|files|issues on|off`, kept in the config's `off`): the phone's
// link, the files a task or a chat line makes, kept and measured, and GitHub issues taken as work. Each is on
// until its word is in the list, and each is checked once, where it starts (`config.ts featureOn`, `featureOff`).
// Only the words live here, so a client reads them without the config's own imports.
export const FEATURES = ['phone', 'files', 'issues'] as const;
export type Feature = (typeof FEATURES)[number];

export const isFeature = (word: string | undefined): word is Feature => FEATURES.some((f) => f === word);

/** Each feature as a sentence names it. */
export const FEATURE_NAMES: Readonly<Record<Feature, string>> = { phone: 'the phone link', files: 'made files', issues: 'GitHub issue intake' };

/** A settings line that turns a feature on or off: `files off`, `phone on`. */
export const featureWord = (word: string): boolean => {
  const [name, how, ...more] = word.split(/\s+/u);
  return isFeature(name) && (how === 'on' || how === 'off') && more.length === 0;
};
