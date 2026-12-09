// **The user's other folders, in the chat's state** (task row 99). The owner typed "lets start with the growth strategy"
// in an empty folder while the strategy's notes sat in another of their folders, which the daemon knew and the chat was
// never told: it asked which product, guessed one, and a worker wrote a generic document. One line a turn now names the
// folders the daemon knows, those keeping notes for agents first, so the model can read the one the line is about.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { attempt } from '../core/result.js';
import type { Elsewhere } from './repo-rows.js';
import { RULES_FILES } from '../workers/rules-files.js';

/** How many folders the line names at most: the ones with notes first, then the newest. */
const SHOWN = 15;

/** The notes files a folder keeps at its root, by name. */
const notesIn = (folder: string): readonly string[] => RULES_FILES.filter((name) => existsSync(join(folder, name)));

/** How much of a folder's notes the line says: its sections' titles, each cut short, all of them cut at a line's
 *  width. A small model ignored a bare list of folders (E167 on Haiku 4.5 and 5.5, Sonnet 5): told what each folder's
 *  notes cover, "growth strategy" meets `Networking and growth` without a read. */
const TOPICS = 12;
const TOPIC_CHARS = 60;
const TOPICS_CHARS = 300;
/** Fewer titles than this, and the notes' first sentence says what they are about too. */
const FEW_TITLES = 2;

/** A title of the top two levels, its numbering off (`## 8. Networking and growth` → `Networking and growth`). */
const titleOf = (line: string): string | null => {
  const title = /^#{1,2} (\S.*)$/u.exec(line)?.[1];
  return title === undefined ? null : title.replace(/^\d+[.)] /u, '').trim();
};

/** What a notes file covers: its top two levels of titles, a title that only names the file left out — and, where it
 *  has fewer than two, the first sentence of its prose too. */
const topicsOf = (text: string, file: string): string => {
  const lines = text.split('\n').map((l) => l.trim());
  const titles = lines.flatMap((l) => titleOf(l) ?? []).filter((t) => t !== file).slice(0, TOPICS);
  const prose = titles.length >= FEW_TITLES ? [] : lines.filter((l) => l !== '' && !l.startsWith('#')).slice(0, 1);
  const all = [...titles, ...prose].map((t) => (t.length > TOPIC_CHARS ? `${t.slice(0, TOPIC_CHARS)}…` : t)).join(' · ');
  return all.length > TOPICS_CHARS ? `${all.slice(0, TOPICS_CHARS)}…` : all;
};

/** The first notes file of a folder, and what it covers; '' where it has none or it cannot be read. */
const coveredBy = (folder: string, notes: readonly string[]): string => {
  const [first] = notes;
  const text = first === undefined ? null : attempt(() => readFileSync(join(folder, first), 'utf8'));
  return first === undefined || text?.ok !== true ? '' : `; its ${first} covers: ${topicsOf(text.value, first)}`;
};

const said = (folder: string, notes: readonly string[]): string => `${basename(folder)} (${folder}${coveredBy(folder, notes)})`;

/** Every folder of the user's the daemon can name: those chatted in, newest first, then the repos it remembers. */
const foldersOf = (elsewhere: Pick<Elsewhere, 'known' | 'chatted'>): readonly string[] => {
  const known = elsewhere.known();
  return [...elsewhere.chatted(), ...(known.ok ? known.value.filter((r) => !r.gone).map((r) => r.repo) : [])].map((f) => resolve(f));
};

/** The line, or nothing where the daemon knows no other folder. */
export const foldersText = (o: { readonly elsewhere?: Pick<Elsewhere, 'known' | 'chatted'>; readonly cwd?: string; readonly repo?: string }): readonly string[] => {
  if (o.elsewhere === undefined) return [];
  const here = new Set([o.cwd, o.repo].filter((p): p is string => p !== undefined && p !== '').map((p) => resolve(p)));
  const others = [...new Set(foldersOf(o.elsewhere))].filter((f) => !here.has(f)).map((folder) => ({ folder, notes: notesIn(folder) }));
  if (others.length === 0) return [];
  const shown = [...others].sort((a, b) => Number(b.notes.length > 0) - Number(a.notes.length > 0)).slice(0, SHOWN);
  const more = others.length - shown.length;
  return [`the user's other folders (read there when the line is about something this one does not hold): ${shown.map((f) => said(f.folder, f.notes)).join('; ')}${more > 0 ? `; and ${String(more)} more` : ''}`];
};
