// The shell lines that wall a run off from every login of the developer's (task row 83): each CLI's home an empty
// folder under the root given, by the variable the CLI reads (`src/providers/login-homes.ts`). `scripts/evals.sh` runs
// it for every set but the vendor one: `eval "$(bun scripts/no-login.mts <root>)"`.
import { raiseWalls, walledHomes } from '../src/providers/login-homes.js';

const root = process.argv[2];
if (root === undefined || root === '') {
  console.error('usage: bun scripts/no-login.mts <root>');
  process.exit(2);
}
const homes = walledHomes(root);
raiseWalls(homes);
for (const [name, dir] of Object.entries(homes)) console.log(`export ${name}=${JSON.stringify(dir)}`);
