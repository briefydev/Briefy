// `/why`: where a kept memory came from, as data for the screen and as text.
import { memoryIdOf, memoryRef } from '../memory/rules.js';
import type { Memory, Store } from '../memory/store.js';
import { reachableFrom } from '../memory/store-memories.js';
import { localMinute } from '../core/time.js';

const RECALL = 5;

const findMemory = (store: Store, query: string, repo: string): Memory | null => {
  const id = memoryIdOf(query);
  if (id !== null) {
    const m = store.memoryById(id);
    // Scoped like the word search beside it: ids are small and reused, so one typed here must not reach another repo's.
    return m.ok && m.value !== null && reachableFrom(m.value, repo) ? m.value : null;
  }
  const hits = store.recall(query, RECALL, repo);
  return hits.ok ? (hits.value.find((m) => m.kind === 'rule') ?? hits.value[0] ?? null) : null;
};

/** Everything `/why` knows about one memory: the screen draws this, the text prints it. */
export type WhyRecord = Pick<Memory, 'id' | 'kind' | 'text' | 'source' | 'provenance' | 'why' | 'repo'> & { readonly bornAt: number };

export const whyOf = (store: Store, query: string, repo: string): WhyRecord | null => {
  const m = findMemory(store, query, repo);
  return m === null ? null : { id: m.id, kind: m.kind, text: m.text, bornAt: m.at, source: m.source, provenance: m.provenance, why: m.why, repo: m.repo };
};

export const whyText = (store: Store, query: string, repo: string): string => {
  if (query.trim() === '') return '/why <memory id or a few words of it>';
  const m = findMemory(store, query, repo);
  if (m === null) return `nothing kept matches "${query}"`;
  return [`${memoryRef(m.id)} ${m.kind}: ${m.text}`, `born ${localMinute(m.at)} · from ${m.source} (${m.provenance})${m.why === '' ? '' : ` · why: ${m.why}`}`].join('\n');
};
