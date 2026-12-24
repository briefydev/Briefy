// One chat on one model, booted for a test with no login and no worker.
import { mustBoot } from '../evals/scripted.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';

/** A boot in `repo` whose chat is on `model`: chosen at its first turn, never at boot, so taken here as `/use` takes it. */
export const chatOn = async (repo: string, model: string, db = ':memory:'): ReturnType<typeof mustBoot> => {
  const b = await mustBoot({ cwd: repo, db, auth: NOTHING_SIGNED_IN, workers: 'none', preferred: model });
  await b.front.select(model);
  return b;
};
