import { expect, it } from 'vitest';
import { shownAddress } from './git-address.js';

it.each([
  ['https://ann:held@host.example/team/app.git', 'https://host.example/team/app.git'],
  ['https://held@host.example:8443/app.git', 'https://host.example:8443/app.git'],
  // The account an ssh address goes to is part of where it goes; its password is not.
  ['ssh://ann:held@host.example/app.git', 'ssh://ann@host.example/app.git'],
  ['ssh://bob@host.example/app.git', 'ssh://bob@host.example/app.git'],
  ['helper::https://ann:held@host.example/app.git', 'helper::https://host.example/app.git'],
  // What follows the path of a web address may hold a key.
  ['https://host.example/app.git?key=held#held', 'https://host.example/app.git'],
  ['http://ann:held@host.example/app.git?key=held', 'http://host.example/app.git'],
  ['helper::https://host.example/app.git?key=held', 'helper::https://host.example/app.git'],
  // Nothing to take out: as it was written.
  ['ssh://bob@host.example/a?b#c.git', 'ssh://bob@host.example/a?b#c.git'],
  ['https://host.example/app.git', 'https://host.example/app.git'],
  ['https://[::1]/app.git', 'https://[::1]/app.git'],
  ['git@host.example:team/app.git', 'git@host.example:team/app.git'],
  ['/srv/git/app.git', '/srv/git/app.git'],
  ['../app.git', '../app.git'],
  // Not one that can be read, so not one that is shown.
  ['https://ann:held/1@host.example/app.git', null],
])('shows %s with nothing in it that may hold a sign-in', (address, shown) => {
  expect(shownAddress(address)).toBe(shown);
});
