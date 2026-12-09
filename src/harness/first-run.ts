// The first run, wired once (task row 54): the dry run beside the daemon's repos, its four calls and the one-time
// tips — the same for the daemon and for the eval that stands one up, so the eval meets what a person meets.
import type { Repos } from './repos.js';
import type { Booted, BootOptions } from './booted.js';
import type { Shared } from './boot.js';
import type { Handler } from './handlers.js';
import { createDryRun } from './dry-run.js';
import { startTips } from './first-tips.js';
import { taskIn } from '../memory/store.js';
import { tourRoutes, tourWatched } from './tour-routes.js';

export type FirstRun = {
  /** What `createRepos` hands one folder beyond its boot: the dry run's repo gets its scripted worker. */
  readonly bootFor: (cwd: string) => Partial<BootOptions>;
  /** `tour.offer`, `tour.start`, `tour.end`, `tour.skip` — answered by the daemon, ahead of any attachment. */
  readonly routes: ReadonlyMap<string, Handler>;
  /** Put away a dry run a stopped daemon left behind, and start listening for the tips' moments. */
  readonly start: () => void;
};

/** `repos` is read late: the repos are made with this file's `bootFor`, and this file's dry run attaches through them. */
export const firstRun = (o: { readonly shared: Shared; readonly first: Booted; readonly home: string; readonly repos: () => Repos }): FirstRun => {
  const { shared } = o;
  const dryRun = createDryRun({ home: o.home, attach: (f) => o.repos().attach(f), release: (f) => o.repos().release(f), archive: o.first.elsewhere.archive, store: shared.store, watched: () => tourWatched(shared) });
  return {
    bootFor: dryRun.bootFor,
    routes: tourRoutes({ dryRun, config: shared.config, save: shared.save, store: shared.store, of: (repo) => o.repos().of(repo) }),
    start: () => {
      void dryRun.sweep(shared.config());
      startTips({ bus: shared.bus, config: shared.config, save: shared.save, skip: dryRun.owns, own: (id) => taskIn(shared.store, id)?.goalId === null });
    },
  };
};
