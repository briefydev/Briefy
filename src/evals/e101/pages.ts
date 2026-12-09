// The fixture app E101 records and replays (T7's gate): the list app (E98, E100), served on a loopback port by
// node itself with its heading, its Settings route and its Save button as the eval has them now — so a label,
// a route, or a button's words can change between the recording and the replay.
import { serveApp, type Fixture } from '../app-fixture.js';
import { listApp, type ListApp } from '../list-app.js';

const SAVE_MS = 50;

export type State = { title: string; settingsPath: string; save: string };

/** The app as recorded: its state is what the eval turns. */
export const serveFixture = async (): Promise<Fixture & { readonly state: State }> => {
  const state: State = { title: 'List', settingsPath: '/list/settings', save: 'Save' };
  const page = (): string => listApp(state satisfies ListApp);
  const f = await serveApp({ spa: '/list', apis: { '/api/save': { ms: SAVE_MS, body: { saved: true } } }, routes: { '/list': page } });
  return { ...f, state };
};
