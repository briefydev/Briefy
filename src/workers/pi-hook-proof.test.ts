// Briefy's extension in the real Pi, as a session of Briefy's loads it.
import { provesHook } from './hook-proof-fixture.js';
import { PI } from './pi-proof-fixture.js';

/** CI reads this line and installs each as `pi-<version>`: the first one under this name, and a later one. */
const RELEASES = { cli: 'pi', pkg: '@earendil-works/pi-coding-agent', versions: ['0.74.0', '1.11.0'] } as const;

provesHook('Briefy’s extension in a Pi session, from the package under its present name', PI, RELEASES.versions);
