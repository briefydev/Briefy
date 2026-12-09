// **The fast-mode card** (the effort dial at `low`, asked once): what fast mode is, what it costs and where it is billed,
// in the vendor's own numbers. On a plan it bills usage credits only, and an account without them turned on answers
// `extra_usage_disabled` (the owner's, 2026-09-25). Its prices were typed by hand from the vendor's page that day; now
// they are read where every other price is (task row 63): the fetched list's fast-mode price for each model the plan
// says serves fast mode (`supportsFastMode`, kept in the catalog's facts), newest two first — on 2026-10-04 the very
// words typed before. The typed words stand where neither has answered yet.
import { catalog } from './catalog.js';
import { lineOf, shortOf } from './models.js';
import { priceOf } from './prices.js';

/** The vendor's fast-mode prices as read by hand, 2026-09-25: the words for a machine whose lists have not answered. */
const DATED = '$8/$40 per million tokens on Opus 5.5 ($10/$50 on Opus 5)';

/** `claude-opus-5-5` → `Opus 5.5`, the way the vendor's own picker names it. */
const labelOf = (model: string): string => {
  const m = /^([a-z]+)-(\d+)(?:-(\d+))?$/u.exec(shortOf(model));
  if (m === null) return model;
  const name = m[1] ?? '';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${m[2] ?? ''}${m[3] === undefined ? '' : `.${m[3]}`}`;
};

type Fast = { readonly model: string; readonly input: number; readonly output: number };
const money = (f: Fast): string => `$${String(f.input)}/$${String(f.output)}`;

/** The models that serve fast mode and have a fast-mode price, newest first. */
const fastModels = (): readonly Fast[] =>
  Object.entries(catalog().facts ?? {})
    .filter(([, facts]) => facts.fast)
    .flatMap(([model]) => {
      const fast = priceOf(model)?.fast;
      return fast === undefined ? [] : [{ model, ...fast }];
    })
    .sort((a, b) => lineOf(b.model).version - lineOf(a.model).version);

export const fastQuestion = (): string => {
  const [first, second] = fastModels();
  const prices = first === undefined ? DATED : `${money(first)} per million tokens on ${labelOf(first.model)}${second === undefined ? '' : ` (${money(second)} on ${labelOf(second.model)})`}`;
  return `Fast mode at low effort? Opus writes up to 2.5× faster, billed to your usage credits — not your plan — at ${prices}. It needs usage credits turned on (claude.ai → Settings → Usage). Asked once; \`/effort\` says what you chose.`;
};
