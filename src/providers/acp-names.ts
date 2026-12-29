// What the models an agent CLI offers are called: by the CLI's own name for each. Where it gives none, or one name twice,
// the id says the rest, in the form the CLI documents for it: `model[setting=value,…]`.
export type Named = { readonly name: string; /** What tells it from another row of the same name, '' where none has it. */ readonly apart: string };

const FORM = /^([^[\]]+)\[([^[\]]*)\]$/u;
type Read = { readonly model: string; readonly settings: ReadonlyMap<string, string> };
const readOf = (id: string): Read => {
  const [, model, inside = ''] = FORM.exec(id) ?? [];
  if (model === undefined) return { model: id, settings: new Map() };
  return { model, settings: new Map(inside.split(',').filter((s) => s !== '').map((s) => { const [key = '', ...value] = s.split('='); return [key, value.join('=')] as const; })) };
};

const SWITCH: Readonly<Record<string, (key: string) => string>> = { true: (key) => key, false: (key) => `${key} off` };
/** A bare number needs its setting's name beside it; `256k` or `high` says itself. */
const settingSaid = (key: string, value: string): string => {
  const words = key.replaceAll('_', ' ');
  if (Object.hasOwn(SWITCH, value)) return SWITCH[value]?.(words) ?? '';
  return /\p{L}/u.test(value) ? value : `${words} ${value}`;
};
const apartOf = (id: string, twins: readonly string[]): string => {
  if (twins.length === 0) return '';
  const { settings } = readOf(id), others = twins.map((t) => readOf(t).settings);
  const said = [...settings].filter(([key, value]) => others.some((o) => o.get(key) !== value)).map(([key, value]) => settingSaid(key, value)).join(', ');
  return said === '' ? id : said;
};

/** Each of a CLI's models by its id. `names`: what the CLI calls them, where it said. */
export const namedModels = (ids: readonly string[], names: Readonly<Record<string, string>>): ReadonlyMap<string, Named> => {
  const nameOf = (id: string): string => {
    const own = Object.hasOwn(names, id) ? names[id] : undefined;
    return own === undefined || own === id ? readOf(id).model : own;
  };
  return new Map(ids.map((id) => [id, { name: nameOf(id), apart: apartOf(id, ids.filter((t) => t !== id && nameOf(t) === nameOf(id))) }]));
};
