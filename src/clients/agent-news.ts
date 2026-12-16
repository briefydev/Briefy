// The agents' updates and the models a sign-in never listed before, followed for the update pill (the owner, 2026-12-13;
// `providers/cli-news.ts`): looked at as the model lists land, off the boot's path, and the releases at most once a day.
import type { EventBus } from '../core/events.js';
import { catalog, listed } from '../providers/catalog.js';
import { cliNews, type CliNews } from '../providers/cli-news.js';
import { cliReleases } from '../workers/index.js';
import { mayFetch } from './update-notice.js';

export const followAgents = (o: { readonly bus: EventBus; /** Update checks are on (`update.check`). */ readonly on: () => boolean; readonly changed: () => void }): CliNews => {
  const news = cliNews({ rows: cliReleases, models: () => Object.fromEntries(listed(catalog())), changed: o.changed, ...(mayFetch(process.env) ? {} : { latest: () => Promise.resolve(null) }) });
  o.bus.subscribe((e) => {
    if (e.type !== 'models.discovered') return;
    void news.listed();
    if (o.on()) void news.look({ daily: true });
  });
  return news;
};
