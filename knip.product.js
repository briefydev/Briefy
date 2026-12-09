// The product perspective on `knip` (§25.56, 27.1 row 1.39). Read by `scripts/product-exports.mjs`, which owns
// the allowlist and the reasons; never run on its own, because on its own it reports the fixtures too.
//
// `knip.json` is the whole-repo run and stays the source of truth for entries, project, ignores and binaries.
// This file is that file plus three named overrides, spread from it rather than copied, so the two cannot
// drift: an ignore added there is honoured here on the next run, by nobody's remembering.
//
//  · `vitest: false` — knip's vitest plugin makes every `*.test.ts` an entry file, which makes a test a
//    consumer like any other. That is the whole blind spot: an export whose last caller is its own test reads
//    as used, and a test is exactly what a dying function tends to keep.
//  · `project` drops the test files themselves, so nothing in them is parsed as a consumer either.
//  · `ignoreExportsUsedInFile` — an export its own module still calls is over-exported, not dead. There are
//    about a hundred of those here, all of them live code, and reporting them would bury the handful that
//    have no caller at all under noise nobody can act on.
//
// The evals stay in the graph on purpose. `src/evals/**` drives the product from the outside, so code an eval
// exercises is live code, and taking them out reports three exports that run every night. The hole that
// leaves — a dead export kept alive by an eval alone — is smaller than a gate that cries wolf.
import base from './knip.json' with { type: 'json' };

export default {
  ...base,
  vitest: false,
  project: [...base.project, '!src/**/*.test.ts'],
  ignoreExportsUsedInFile: true,
};
