// Test-only: the CLI versions a route was tested on, read where a test needs one. The daily SDK job widens the SDK
// routes' ranges in its own pull request, so a test that wrote a range down would go red there for no fault of the SDK.
import { TESTED_ON, type AdapterId, type TestedOn } from './adapter.js';

/** A route's tested range as `TESTED_ON` holds it. */
export const testedRange = (route: AdapterId): TestedOn => {
  const tested = TESTED_ON[route];
  if (tested === undefined) throw new Error(`${route} has no tested range`);
  return tested;
};

/** A minor release past `version`: outside any range whose newest it is. */
export const pastVersion = (version: string): string =>
  version.replace(/^(\d+)\.(\d+)\..*$/u, (_, major: string, minor: string) => `${major}.${String(Number(minor) + 1)}.0`);
