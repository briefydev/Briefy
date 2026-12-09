// A room holder's entry in its frozen bundle (scale step 3, `keeper-snapshot.ts`): the holder and nothing else, so it
// never loads the checkout's code again — an update or a pull cannot change a holder while it runs.
import { serveKeeper } from './keeper-host.js';

await serveKeeper();
