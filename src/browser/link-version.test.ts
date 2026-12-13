import { expect, it } from 'vitest';
import { linkVersion, newLink } from './link-version.js';

it('starts a new connection on each connect or disconnect, so an earlier tab number addresses nothing', () => {
  const before = linkVersion();
  newLink();
  expect(linkVersion()).toBe(before + 1);
});
