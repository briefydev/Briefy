// `/why` and `/override` (M12.3): a rule can be asked where it came from, and let through once — on the record.
import type { Curator } from '../memory/curator.js';
import { compileRule } from '../memory/ratchet.js';
import { doesPast, memoryIdOf, memoryRef } from '../memory/rules.js';
import type { Memory, Store } from '../memory/store.js';
import { reachableFrom } from '../memory/store-memories.js';
import { localMinute } from '../core/time.js';

/** Two overrides in a row and the rule is not a rule: it becomes feedback, and says so. */
const DEMOTE_AT = 2;
const RECALL = 5;
/** `2026-08-29 17:41`, where the reader is: the date and the minute, nothing finer. */
const when = (at: number | null): string => (at === null ? 'never' : localMinute(at));

const findRule = (store: Store, query: string, repo: string): Memory | null => {
  const id = memoryIdOf(query);
  if (id !== null) {
    const m = store.memoryById(id);
    // By id, scoped like the word search beside it: an id is small and the store reuses them, so one typed here
    // reached straight into another repo's private facts and drew the lot on screen (R27, 2026-09-04).
    return m.ok && m.value !== null && reachableFrom(m.value, repo) ? m.value : null;
  }
  const hits = store.recall(query, RECALL, repo);
  return hits.ok ? (hits.value.find((m) => m.kind === 'rule') ?? hits.value[0] ?? null) : null;
};

/** Everything `/why` knows about one memory, as data (M12.3, S3): the screen draws this, the text prints it. */
export type WhyRecord = {
  readonly id: number;
  readonly kind: string;
  readonly text: string;
  readonly bornAt: number;
  readonly source: string;
  readonly provenance: string;
  readonly why: string;
  readonly corrections: readonly { readonly at: number; readonly from: string }[];
  readonly target: string;
  readonly targetDetail: string;
  readonly fired: number;
  readonly lastFiredAt: number | null;
  readonly overrides: number;
  /** The last override given, kept when a later refusal breaks the run `overrides` counts. */
  readonly lastOverride: { readonly at: number; readonly why: string } | null;
  readonly repo: string | null;
};

type RatchetPart = Pick<WhyRecord, 'corrections' | 'fired' | 'lastFiredAt' | 'overrides' | 'lastOverride'>;
const NO_RATCHET: RatchetPart = { corrections: [], fired: 0, lastFiredAt: null, overrides: 0, lastOverride: null };
const ratchetPart = (store: Store, id: number): RatchetPart => {
  const r = store.ratchetOf(id);
  if (!r.ok || r.value === null) return NO_RATCHET;
  const { corrections, fired, lastFiredAt, overrides, lastOverride } = r.value;
  return { corrections, fired, lastFiredAt, overrides, lastOverride };
};

/** What a rule compiled to, and what holds it there: the check the verifier runs, the paths the jail denies — or, for
 *  a rule none of the six holds, what it does all the same (row 41, `rules.ts doesPast`): its ack says so and sends
 *  the owner here with "/why explains it". */
const targetPart = (m: Memory): Pick<WhyRecord, 'target' | 'targetDetail'> => {
  if (m.kind !== 'rule') return { target: '', targetDetail: '' };
  const c = compileRule(m.text);
  return { target: c.target, targetDetail: c.check?.run ?? (c.paths.length > 0 ? c.paths.join(', ') : (doesPast(c.target, m.text)?.said ?? '')) };
};

export const whyOf = (store: Store, query: string, repo: string): WhyRecord | null => {
  const m = findRule(store, query, repo);
  if (m === null) return null;
  return { id: m.id, kind: m.kind, text: m.text, bornAt: m.at, source: m.source, provenance: m.provenance, why: m.why, repo: m.repo, ...ratchetPart(store, m.id), ...targetPart(m) };
};

const compiledLine = (m: Memory): string[] => {
  const { target, targetDetail } = targetPart(m);
  return target === '' ? [] : [`compiled to: ${target}${targetDetail === '' ? '' : ` (${targetDetail})`}`];
};

const ratchetLines = (store: Store, id: number): string[] => {
  const r = store.ratchetOf(id);
  if (!r.ok || r.value === null) return [];
  const { corrections, fired, lastFiredAt, overrides, lastOverride } = r.value;
  const streak = overrides === 0 ? '' : ` · overridden ${String(overrides)} in a row`;
  const last = lastOverride === null ? [] : [`last overridden ${when(lastOverride.at)} · "${lastOverride.why}"`];
  return [...corrections.map((c) => `corrected ${when(c.at)} · was: ${c.from}`), `fired ${String(fired)} time${fired === 1 ? '' : 's'} · last ${when(lastFiredAt)}${streak}`, ...last];
};

/** Birth, lineage, target, and the last time it bound — from the store, no model. */
export const whyText = (store: Store, query: string, repo: string): string => {
  if (query.trim() === '') return '/why <memory id or a few words of the rule>';
  const m = findRule(store, query, repo);
  if (m === null) return `nothing kept matches "${query}"`;
  const born = `born ${when(m.at)} · from ${m.source} (${m.provenance})${m.why === '' ? '' : ` · why: ${m.why}`}`;
  return [`${memoryRef(m.id)} ${m.kind}: ${m.text}`, born, ...compiledLine(m), ...ratchetLines(store, m.id)].join('\n');
};

/** One refused action through, with a reason on the record; the second in a row demotes the rule to feedback. */
export const overrideText = (store: Store, curator: Curator, id: number, why: string): string => {
  if (!Number.isInteger(id) || id <= 0) return '/override <memory id> <why>';
  if (why.trim() === '') return 'an override needs a reason: /override <id> <why>';
  const m = store.memoryById(id);
  if (!m.ok || m.value === null) return `no memory ${memoryRef(id)}`;
  if (m.value.kind !== 'rule') return `${memoryRef(id)} is ${m.value.kind}, not a rule; nothing to override`;
  const n = store.overridden(id, Date.now(), why);
  if (!n.ok) return n.error.message;
  if (n.value >= DEMOTE_AT) {
    curator.propose({ text: m.value.text, kind: 'feedback', tags: ['demoted'], source: `override:${memoryRef(id)}` });
    curator.forget(id);
    return `${memoryRef(id)} overridden ${String(n.value)} times in a row — it is feedback now, not a rule: "${m.value.text}"`;
  }
  // Nothing is started here (walk 7): the person asked once, was refused, and must hear that the next ask goes through.
  return `${memoryRef(id)} will let the next action it refuses through, once — "${why}" is on the record. Ask again and it goes through`;
};
