// Whether a workflow's own words say it checks a pull request (`pr-known.ts`): its `on:` block alone, since a step's `git push`
// or an action's `tags:` triggers nothing. A block this does not read — YAML's flow maps — is taken as one that does.

/** The lines of the file's `on:` block, its comments out. */
const onBlock = (text: string): readonly string[] => {
  const lines = text.split('\n').map((l) => l.split(' #')[0] ?? '').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  const at = lines.findIndex((l) => /^["']?on["']?:/u.test(l));
  if (at < 0) return [];
  const rest = lines.slice(at + 1), end = rest.findIndex((l) => /^[^\s-]/u.test(l));
  return [lines[at] ?? '', ...(end < 0 ? rest : rest.slice(0, end))];
};
const indent = (line: string): number => line.length - line.trimStart().length;
/** What is written under this event of the block, or null where the block does not name it. */
const under = (block: readonly string[], event: string): readonly string[] | null => {
  const at = block.findIndex((l) => l.split(/[\s[\],:'"{}]+/u).includes(event)), line = block[at];
  if (line === undefined) return null;
  const rest = block.slice(at + 1), end = rest.findIndex((l) => indent(l) <= indent(line));
  return at === 0 ? [] : end < 0 ? rest : rest.slice(0, end);
};
/** What an event's branches are written as: none, a list of names, or a pattern or a spelling this does not read. */
const branchesOf = (event: readonly string[]): readonly string[] | 'any' | 'unread' => {
  const at = event.findIndex((l) => l.trim().startsWith('branches:')), line = event[at];
  if (line === undefined) return 'any';
  const rest = event.slice(at + 1), end = rest.findIndex((l) => !l.trim().startsWith('-'));
  const text = [line.trim().slice('branches:'.length), ...(end < 0 ? rest : rest.slice(0, end))].join(' ');
  const names = text.split(/[\s[\],'"]+/u).filter((name) => name !== '' && name !== '-');
  const open = text.includes('[') !== text.includes(']');
  return open || names.length === 0 || names.some((name) => !/^[\w./-]+$/u.test(name)) ? 'unread' : names;
};
/** Whether an event held to these branches runs for a PR into, or a push of, what is asked: one this cannot read does. */
const reaches = (branches: ReturnType<typeof branchesOf>, base: string | null): boolean =>
  typeof branches === 'string' || (base !== null && branches.includes(base));
/** Held to tags alone: a release's push. */
const tagsOnly = (push: readonly string[]): boolean => push.some((l) => l.trim().startsWith('tags:')) && !push.some((l) => l.trim().startsWith('branches'));
/** Whether this workflow runs on a pull request into `base`: on its own event, or on a push of any branch. */
export const runsOnPr = (text: string, base: string): boolean => {
  const block = onBlock(text), pr = under(block, 'pull_request'), push = under(block, 'push');
  if (pr !== null && reaches(branchesOf(pr), base)) return true;
  return push !== null && !tagsOnly(push) && reaches(branchesOf(push), null);
};
