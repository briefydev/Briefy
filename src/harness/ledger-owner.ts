// **The owner sees the ledger and corrects it** (Part D of the owner's 2026-10-17 goal: "I want briefy to manage its
// chat smarter than you"). `/ledger` shows what this conversation holds open, `/ledger all` what it closed too; the
// owner strikes an item, or corrects it in words, and the next turn reads the corrected ledger (`front-session.ts`).
// Both are rows of the folder's own ledger (`ledger.ts`): a strike is a `ledger.marked` the owner made, a correction
// the owner's words noted (`from: 'owner'`) with the old item superseded by them. Read from the attachment's own view,
// so an item of another folder is never found here, and nothing of it changes.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { localDate } from '../core/time.js';
import { fitted } from '../core/tokens.js';
import type { Store } from '../memory/store.js';
import { ledgerOf, type LedgerItem } from './ledger.js';
import { LEDGER, quotedWords } from './ledger-read.js';

type Owning = { readonly store: Pick<Store, 'recent'>; readonly bus: Pick<EventBus, 'emit'>; readonly folder: string };

const kindWord = (i: LedgerItem): string => (i.kind === 'commitment' ? 'you said you would' : i.kind);
const onWords = (i: LedgerItem): string => (i.about === '' ? '' : ` (on: ${i.about})`);
const itemWords = (i: LedgerItem): string => `${kindWord(i)}: ${quotedWords(i)}${onWords(i)}`;
const isOpen = (i: LedgerItem): boolean => i.status === 'open';

/** The open items as a thread is handed them, oldest first: what each is, the day it was said, its words quoted short,
 *  what it was about, and what it took the place of — a thread asked about a decision after a restart had the words and
 *  nothing else, so it could give no date and could not tell one that no longer stands (E170). */
export const standingLines = (items: readonly LedgerItem[]): readonly string[] => {
  const replaced = new Map(items.flatMap((i) => (i.status === 'superseded' && i.by !== null ? [[i.by, i] as const] : [])));
  return items.filter(isOpen).map((i) => {
    const was = replaced.get(i.id);
    const supersedes = was === undefined ? '' : ` (supersedes, from ${localDate(was.at)}: ${quotedWords(was)})`;
    return `- ${kindWord(i)}, ${localDate(i.at)}: ${quotedWords(i)}${onWords(i)}${supersedes}`;
  });
};

const USAGE = 'usage: /ledger [all] · /ledger strike <n> · /ledger correct <n> <words>';
const ALL = '/ledger all shows the closed ones';
const listed = (i: LedgerItem): string => `- #${String(i.id)} ${itemWords(i)}`;
const closedWord = (i: LedgerItem): string => (i.status === 'superseded' ? `superseded by #${String(i.by)}` : i.status);

/** The open items, oldest first, or the empty state that says what would land there. */
const openLines = (items: readonly LedgerItem[]): readonly string[] => {
  const open = items.filter(isOpen);
  if (open.length === 0) return ['the ledger holds nothing open yet — your decisions, the facts you state and what Briefy says it will do land here'];
  return ['open in this conversation’s ledger, oldest first:', ...open.map(listed)];
};

/** `/ledger`: the open items, and what can be done with them. */
const openSaid = (items: readonly LedgerItem[]): string =>
  [...openLines(items), items.some(isOpen) ? `/ledger strike <n> takes one out · /ledger correct <n> <words> puts it right · ${ALL}` : ALL].join('\n');

/** `/ledger all`: the open items, then the closed ones with what closed each. */
const allSaid = (items: readonly LedgerItem[]): string => {
  const closed = items.filter((i) => !isOpen(i));
  return [...openLines(items), ...(closed.length === 0 ? ['nothing in it is closed yet'] : ['closed:', ...closed.map((i) => `${listed(i)} — ${closedWord(i)}`)])].join('\n');
};

/** The open item a word names, `7` or `#7`, in this folder's ledger — never a closed one, never another folder's. */
const openItem = (items: readonly LedgerItem[], word: string | undefined): Result<LedgerItem, string> => {
  const id = (word ?? '').replace(/^#/u, '');
  if (!/^\d+$/u.test(id)) return err(word === undefined ? `${USAGE} — name the item by its number` : `${word} is not an item number — ${USAGE}`);
  const item = items.find((i) => i.id === Number(id) && isOpen(i));
  return item === undefined ? err(`#${id} is not open in this conversation’s ledger — /ledger lists what is`) : ok(item);
};

/** `/ledger strike <n>`: the item closed by the owner, kept among the closed ones. */
const struck = (d: Owning, items: readonly LedgerItem[], words: readonly string[]): Result<string, string> => {
  if (words.length > 1) return err(`${USAGE} — strike takes one item`);
  const item = openItem(items, words[0]);
  if (!item.ok) return err(item.error);
  d.bus.emit({ type: 'ledger.marked', item: item.value.id, status: 'struck', by: null });
  return ok(`struck #${String(item.value.id)} — the next turn reads the ledger without it · ${ALL}`);
};

/** `/ledger correct <n> <words>`: the owner's words noted in the item's place, the old item superseded by them. */
const corrected = (d: Owning, items: readonly LedgerItem[], words: readonly string[]): Result<string, string> => {
  const item = openItem(items, words[0]);
  if (!item.ok) return err(item.error);
  const old = item.value;
  const said = words.slice(1).join(' ').trim();
  if (said === '') return err(`usage: /ledger correct ${String(old.id)} <words> — say what stands instead`);
  const noted = d.bus.emit({ type: 'ledger.noted', kind: old.kind, words: said, about: old.about, turn: old.turn, from: 'owner', ref: old.ref });
  if (noted === null) return err('store closed: ledger.noted dropped');
  d.bus.emit({ type: 'ledger.marked', item: old.id, status: 'superseded', by: noted.seq });
  return ok(`#${String(old.id)} now reads, as #${String(noted.seq)}: ${said} — the next turn reads it so`);
};

/** `/ledger [all|strike <n>|correct <n> <words>]`, on the folder whose conversation this is. */
export const ledgerSaid = (d: Owning, words: readonly string[]): Result<string, string> => {
  const [sub, ...rest] = words;
  const items = ledgerOf(d.store, d.folder);
  if (sub === undefined) return ok(openSaid(items));
  if (sub === 'all' && rest.length === 0) return ok(allSaid(items));
  if (sub === 'strike') return struck(d, items, rest);
  if (sub === 'correct') return corrected(d, items, rest);
  return err(`${USAGE} — ${sub === 'all' ? '/ledger all takes nothing after it' : `no /ledger ${sub}`}`);
};

/** The owner's edits closed after `after`, a seq — struck, or superseded by the owner's own words — as lines a thread
 *  reads, and the newest of them, so each is told once. */
export const ledgerNews = (items: readonly LedgerItem[], after: number): { readonly lines: readonly string[]; readonly mark: number } => {
  const byId = new Map(items.map((i) => [i.id, i]));
  const now = (i: LedgerItem): LedgerItem | undefined => (i.status === 'superseded' && i.by !== null ? byId.get(i.by) : undefined);
  const edits = items.filter((i) => i.mark > after && (i.status === 'struck' || now(i)?.from === 'owner'));
  const lines = edits.map((i) => (i.status === 'struck' ? `- struck, it no longer stands: ${itemWords(i)}` : `- was: ${itemWords(i)}\n  now: ${quotedWords(now(i) ?? i)}`));
  return { lines, mark: Math.max(after, ...edits.map((i) => i.mark)) };
};

/** What the next turn is told of the owner's edits since `after`, and the whole open ledger as it now stands — or null
 *  where the owner changed nothing since. */
export const ownerNote = (items: readonly LedgerItem[], after: number): { readonly text: string; readonly mark: number } | null => {
  const news = ledgerNews(items, after);
  if (news.lines.length === 0) return null;
  const open = fitted(standingLines(items), LEDGER.carryTokens);
  const standing = open.length === 0 ? ['Nothing in it is open now.'] : ['What it holds open now, oldest first:', ...open];
  return { text: ['The owner corrected this conversation’s ledger; this stands over anything said before it:', ...news.lines, ...standing].join('\n'), mark: news.mark };
};
