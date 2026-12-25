// Briefy's extension in the real Pi, from the package that carried it under its first name.
import { provesHook } from './hook-proof-fixture.js';
import { PI } from './pi-proof-fixture.js';

/** CI reads this line and installs each as `pi-<version>`: the last one under this name. */
const RELEASES = { cli: 'pi', pkg: '@mariozechner/pi-coding-agent', versions: ['0.73.1'] } as const;

provesHook('Briefy’s extension in a Pi session, from the package under its first name', PI, RELEASES.versions);
