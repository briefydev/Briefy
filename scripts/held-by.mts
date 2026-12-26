// Test-only: who holds the objects a heap snapshot counts too many of. For each class, the shortest ways from a root.
import { readFileSync } from 'node:fs';

type Heap = { readonly version: number; readonly type: string; readonly nodes: number[]; readonly nodeClassNames: string[]; readonly edges: number[]; readonly edgeTypes: string[]; readonly edgeNames: string[]; readonly roots?: number[]; readonly labels?: string[] };
const h = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8')) as Heap;
const DEBUG = h.type === 'GCDebugging', N = DEBUG ? 7 : 4;
console.log(`${h.type} v${String(h.version)} · nodes ${String(h.nodes.length / N)} · edges ${String(h.edges.length / 4)}`);
const className = new Map<number, string>(), label = new Map<number, string>(), size = new Map<number, number>();
for (let i = 0; i < h.nodes.length; i += N) {
  const id = h.nodes[i] ?? 0;
  className.set(id, h.nodeClassNames[h.nodes[i + 2] ?? 0] ?? '?'); size.set(id, h.nodes[i + 1] ?? 0);
  if (DEBUG) label.set(id, h.labels?.[h.nodes[i + 4] ?? 0] ?? '');
}
const said = (e: number): string => { const t = h.edgeTypes[h.edges[e + 2] ?? 0] ?? '?', d = h.edges[e + 3] ?? 0; return t === 'Internal' ? '' : t === 'Index' ? `[${String(d)}]` : `.${h.edgeNames[d] ?? '?'}`; };
const out = new Map<number, number[]>(), into = new Map<number, number[]>();
for (let e = 0; e < h.edges.length; e += 4) {
  const a = h.edges[e] ?? 0, b = h.edges[e + 1] ?? 0;
  (out.get(a) ?? out.set(a, []).get(a))?.push(e); (into.get(b) ?? into.set(b, []).get(b))?.push(e);
}
const reasons = new Map<number, string>();
for (let i = 0; i < (h.roots?.length ?? 0); i += 3) reasons.set(h.roots?.[i] ?? 0, `${h.labels?.[h.roots?.[i + 1] ?? 0] ?? ''} ${h.labels?.[h.roots?.[i + 2] ?? 0] ?? ''}`.trim());
const from = new Map<number, number>([[0, -1]]), queue = [0];
for (const id of reasons.keys()) if (!from.has(id)) { from.set(id, -1); queue.push(id); }
for (let i = 0; i < queue.length; i += 1) for (const e of out.get(queue[i] ?? 0) ?? []) { const b = h.edges[e + 1] ?? 0; if (!from.has(b)) { from.set(b, e); queue.push(b); } }
const name = (id: number): string => `${className.get(id) ?? '?'}${(label.get(id) ?? '') === '' ? '' : `<${(label.get(id) ?? '').slice(0, 60)}>`}`;
const way = (id: number): string => {
  const parts: string[] = [];
  let at = id;
  for (let e = from.get(at); e !== undefined && e >= 0; e = from.get(at)) { parts.unshift(`${said(e)} ${name(at)}`); at = h.edges[e] ?? 0; }
  return `${at === 0 ? 'root' : `ROOT(${reasons.get(at) ?? '?'}) ${name(at)}`} -> ${parts.join(' -> ')}`;
};
for (const wanted of ['Subprocess', 'ReadableStream', 'AbortSignal', 'AbortController', 'Statement', 'Timeout', 'Promise', 'AsyncFunction', 'AsyncGenerator', 'Map', 'Set', 'string', 'Object', 'Function']) {
  const ids = [...className].filter(([, c]) => c === wanted).map(([id]) => id), ways = new Map<string, number[]>();
  for (const id of ids) { const w = from.has(id) ? way(id).replaceAll(/\[\d+\]/gu, '[n]') : 'not reached'; (ways.get(w) ?? ways.set(w, []).get(w))?.push(id); }
  console.log(`\n== ${wanted}: ${String(ids.length)}, ${String(Math.round(ids.reduce((n, id) => n + (size.get(id) ?? 0), 0) / 1024))} KB`);
  for (const [w, held] of [...ways].sort((a, b) => b[1].length - a[1].length).slice(0, wanted === 'Subprocess' ? 25 : 14)) console.log(`${String(held.length).padStart(6)}  ${w.slice(0, 900)}`);
  if (wanted === 'Subprocess') for (const id of ids.slice(0, 6)) console.log(`   one: in ${(into.get(id) ?? []).map((e) => `${name(h.edges[e] ?? 0)}${said(e)}`).join(' | ')}\n        out ${(out.get(id) ?? []).map((e) => `${said(e)} ${name(h.edges[e + 1] ?? 0)}`).join(' | ')}`);
}
