// Where each E91 owner's memory sits in a finalized capture's heaps, read from each snapshot's own edges after the run,
// never inside the measured client. Bun 1.4.2 records no edge into a Map or Set entry (probed with one class per holder:
// closure, timer and listener members are reached, Map and Set members are not), so an owner held there reads
// unattributable, never 0.
// The cleanup heap is the cleanup check's proof: Bun writes a snapshot from a full collection's marking, so a released
// owner is absent from it (probed: a dropped closure and a cleared timer leave no node), while one still held is present.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { artifactDigest, snapshotSchema } from './retention-pair.js';
import { retentionDirectory } from './retention.js';

const JSON_INDENT = 2;
const KINDS = ['board', 'tab-read', 'timeline', 'transcript', 'peek', 'diff'] as const;
type OwnerKind = typeof KINDS[number];
/** An owner is what an edge of this name reaches; `via`, when given, names an edge into that edge's holder. */
type Rule = { readonly edge: string; readonly via?: string };
const OWNER_EDGES: Readonly<Record<OwnerKind, readonly Rule[]>> = {
  // board-fetch.ts boardEffect's readers Map
  board: [{ edge: 'readers' }],
  // Extra.boardReads: each cockpit tab's held read
  'tab-read': [{ edge: 'boardReads' }],
  // Watched.calls, and timeline-fetch.ts timelineEffect's windows Map
  timeline: [{ via: 'watched', edge: 'calls' }, { edge: 'windows' }],
  transcript: [{ via: 'screen', edge: 'lines' }, { edge: 'paged' }],
  peek: [{ edge: 'peeks' }],
  diff: [{ via: 'extra', edge: 'diff' }, { via: 'cache', edge: 'diff' }],
};
const RULES = Map.groupBy(KINDS.flatMap((kind) => OWNER_EDGES[kind].map((rule) => ({ kind, ...rule }))), ({ edge }) => edge);
/** Edges a program names: an object's property or a closure's captured variable. */
const NAMED = new Set(['property', 'context']);
/** V8's format numbers these edges by index rather than naming them from the string table. */
const INDEXED = new Set(['element', 'hidden']);
const COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);
const TIMERS = new Set(['Timeout', 'Immediate']);

const typesSchema = z.tuple([z.array(z.string())]).rest(z.unknown());
// The flat rows run to millions of numbers and the manifest already authenticated their bytes: shape only, not each number.
const flat = z.custom<readonly number[]>((value) => Array.isArray(value));
const heapSchema = z.object({
  snapshot: z.object({ meta: z.object({
    node_fields: z.array(z.string()), node_types: typesSchema, edge_fields: z.array(z.string()), edge_types: typesSchema,
  }) }),
  nodes: flat, edges: flat, strings: z.array(z.string()),
});
type Heap = z.infer<typeof heapSchema>;
type Holder = 'closure' | 'timer' | 'listener' | 'property';
type Owner = { readonly node: string } & ({ readonly path: readonly string[]; readonly holder: Holder; readonly retainedBytes: number }
  | { readonly path: readonly string[] | null; readonly retainedBytes: 'unattributable'; readonly why: string });
type HeapOwners = readonly { readonly kind: OwnerKind; readonly owners: readonly Owner[] }[];

const at = (values: ArrayLike<number>, i: number): number => values[i] ?? 0;
const fieldOf = (fields: readonly string[], name: string): number => {
  const i = fields.indexOf(name);
  if (i < 0) throw new Error(`retention: heap snapshot has no ${name} field`);
  return i;
};

/** The snapshot as V8's format lays it out (`snapshot.meta`): flat node rows, and each node's edges in node order. */
const graphOf = (heap: Heap) => {
  const { node_fields: nodeFields, edge_fields: edgeFields, node_types: [nodeTypes], edge_types: [edgeTypes] } = heap.snapshot.meta;
  const nodeWidth = nodeFields.length, edgeWidth = edgeFields.length;
  const typeAt = fieldOf(nodeFields, 'type'), nameAt = fieldOf(nodeFields, 'name'), selfAt = fieldOf(nodeFields, 'self_size');
  const countAt = fieldOf(nodeFields, 'edge_count');
  const kindAt = fieldOf(edgeFields, 'type'), labelAt = fieldOf(edgeFields, 'name_or_index'), toAt = fieldOf(edgeFields, 'to_node');
  const count = heap.nodes.length / nodeWidth, edges = heap.edges.length / edgeWidth;
  const first = new Uint32Array(count + 1), source = new Uint32Array(edges), to = new Uint32Array(edges);
  for (let v = 0; v < count; v += 1) first[v + 1] = at(first, v) + at(heap.nodes, v * nodeWidth + countAt);
  if (at(first, count) !== edges) throw new Error('retention: heap snapshot edge counts disagree with its edges');
  for (let v = 0; v < count; v += 1) source.fill(v, at(first, v), at(first, v + 1));
  for (let e = 0; e < edges; e += 1) to[e] = at(heap.edges, e * edgeWidth + toAt) / nodeWidth;
  const weak = edgeTypes.indexOf('weak');
  const edgeType = (e: number): string => edgeTypes[at(heap.edges, e * edgeWidth + kindAt)] ?? '';
  const name = (v: number): string => heap.strings[at(heap.nodes, v * nodeWidth + nameAt)] ?? '';
  const type = (v: number): string => nodeTypes[at(heap.nodes, v * nodeWidth + typeAt)] ?? '';
  return {
    count, first, source, to, edgeType, type,
    isWeak: (e: number): boolean => at(heap.edges, e * edgeWidth + kindAt) === weak,
    edgeName: (e: number): string => {
      const raw = at(heap.edges, e * edgeWidth + labelAt);
      return INDEXED.has(edgeType(e)) ? String(raw) : heap.strings[raw] ?? '';
    },
    label: (v: number): string => name(v) || `(${type(v)})`,
    self: (v: number): number => at(heap.nodes, v * nodeWidth + selfAt),
  };
};
type Graph = ReturnType<typeof graphOf>;
type InEdges = { readonly start: Uint32Array; readonly list: Uint32Array };

/** Every strong edge into each node, from any node: an unreachable holder still names what it holds. */
const inEdgesOf = (g: Graph): InEdges => {
  const start = new Uint32Array(g.count + 1);
  for (let e = 0; e < g.to.length; e += 1) if (!g.isWeak(e)) start[at(g.to, e) + 1] = at(start, at(g.to, e) + 1) + 1;
  for (let v = 0; v < g.count; v += 1) start[v + 1] = at(start, v + 1) + at(start, v);
  const next = start.slice(0, g.count), list = new Uint32Array(at(start, g.count));
  for (let e = 0; e < g.to.length; e += 1) {
    if (g.isWeak(e)) continue;
    const v = at(g.to, e);
    list[at(next, v)] = e;
    next[v] = at(next, v) + 1;
  }
  return { start, list };
};

/** The edge into each node on its fewest-edge path from the root (node 0), or -1 where no strong edge reaches it. */
const nearestOf = (g: Graph): Int32Array => {
  const via = new Int32Array(g.count).fill(-1), queue = new Uint32Array(g.count), seen = new Uint8Array(g.count);
  seen[0] = 1;
  for (let head = 0, tail = 1; head < tail; head += 1) {
    const v = at(queue, head);
    for (let e = at(g.first, v); e < at(g.first, v + 1); e += 1) {
      const w = at(g.to, e);
      if (g.isWeak(e) || at(seen, w) === 1) continue;
      seen[w] = 1; via[w] = e; queue[tail] = w; tail += 1;
    }
  }
  return via;
};

/** Depth-first finishing order from the root: a dominator always finishes after every node it dominates. */
const finishOrder = (g: Graph): { readonly post: Int32Array; readonly order: Uint32Array } => {
  const post = new Int32Array(g.count).fill(-1), order = new Uint32Array(g.count), next = g.first.slice(0, g.count);
  const stack = new Uint32Array(g.count), seen = new Uint8Array(g.count);
  let top = 1, done = 0;
  seen[0] = 1;
  while (top > 0) {
    const v = at(stack, top - 1), e = at(next, v);
    if (e < at(g.first, v + 1)) {
      next[v] = e + 1;
      const w = at(g.to, e);
      if (!g.isWeak(e) && at(seen, w) === 0) { seen[w] = 1; stack[top] = w; top += 1; }
    } else {
      top -= 1; post[v] = done; order[done] = v; done += 1;
    }
  }
  return { post, order: order.subarray(0, done) };
};

/** Cooper, Harvey and Kennedy's iterative dominators; a node's retained size is its dominator subtree's self sizes. */
const retainedOf = (g: Graph, into: InEdges): Float64Array => {
  const { post, order } = finishOrder(g);
  const idom = new Int32Array(g.count).fill(-1);
  idom[0] = 0;
  const meet = (from: number, other: number): number => {
    let a = from, b = other;
    while (a !== b) {
      while (at(post, a) < at(post, b)) a = at(idom, a);
      while (at(post, b) < at(post, a)) b = at(idom, b);
    }
    return a;
  };
  const dominator = (v: number): number => {
    let found = -1;
    for (let i = at(into.start, v); i < at(into.start, v + 1); i += 1) {
      const p = at(g.source, at(into.list, i));
      if (p !== v && at(idom, p) >= 0) found = found < 0 ? p : meet(p, found);
    }
    return found;
  };
  // Reverse finishing order, less the root: it finishes last and is its own dominator.
  const reverse = order.subarray(0, -1).toReversed();
  for (let changed = true; changed;) {
    changed = false;
    for (const v of reverse) {
      const d = dominator(v);
      if (d !== at(idom, v)) { idom[v] = d; changed = true; }
    }
  }
  const retained = new Float64Array(g.count);
  for (const v of order) {
    retained[v] = at(retained, v) + g.self(v);
    if (v !== 0) retained[at(idom, v)] = at(retained, at(idom, v)) + at(retained, v);
  }
  return retained;
};

/** Each kind's owner nodes: what a matching named edge reaches, from a holder reachable or not. */
const ownersOf = (g: Graph, into: InEdges): ReadonlyMap<OwnerKind, ReadonlySet<number>> => {
  const heldUnder = (v: number, name: string): boolean => {
    for (let i = at(into.start, v); i < at(into.start, v + 1); i += 1) {
      const e = at(into.list, i);
      if (NAMED.has(g.edgeType(e)) && g.edgeName(e) === name) return true;
    }
    return false;
  };
  const found = new Map(KINDS.map((kind) => [kind, new Set<number>()]));
  for (let e = 0; e < g.to.length; e += 1) {
    // Every owner is data: a function of an owner's name, such as Bun 1.4.2's built-in Iterator.prototype.windows, is none.
    const rules = NAMED.has(g.edgeType(e)) && g.type(at(g.to, e)) !== 'closure' ? RULES.get(g.edgeName(e)) : undefined;
    for (const { kind, via } of rules ?? []) {
      if (via === undefined || heldUnder(at(g.source, e), via)) found.get(kind)?.add(at(g.to, e));
    }
  }
  return found;
};

/** The nearest holder on the path: a captured variable is its closure's, unless that closure is a timer's or a listener's. */
const holderOf = (g: Graph, steps: readonly number[]): Holder => {
  let holder: Holder = 'property', anchored = false;
  for (const e of steps) {
    const anchor = TIMERS.has(g.label(at(g.source, e))) ? 'timer' : g.edgeName(e) === '_events' ? 'listener' : null;
    if (anchor !== null) {
      holder = anchor; anchored = true;
    } else if (g.edgeType(e) === 'context') {
      holder = anchored ? holder : 'closure'; anchored = false;
    }
  }
  return holder;
};

type Reach = { readonly via: Int32Array; readonly retained: Float64Array };
const ownerOf = (g: Graph, reach: Reach, v: number): Owner => {
  const node = g.label(v);
  if (v !== 0 && at(reach.via, v) < 0) return { node, path: null, retainedBytes: 'unattributable', why: 'no recorded edge reaches it from a GC root' };
  const steps: number[] = [];
  for (let e = at(reach.via, v); e >= 0; e = at(reach.via, at(g.source, e))) steps.unshift(e);
  const path = steps.map((e) => `${g.label(at(g.source, e))} --${g.edgeType(e)}:${g.edgeName(e)}-->`);
  if (COLLECTIONS.has(node)) return { node, path, retainedBytes: 'unattributable', why: `${node} entries carry no snapshot edges` };
  return { node, path, holder: holderOf(g, steps), retainedBytes: at(reach.retained, v) };
};

const heapOwners = (raw: unknown): HeapOwners => {
  const g = graphOf(heapSchema.parse(raw)), into = inEdgesOf(g);
  const reach = { via: nearestOf(g), retained: retainedOf(g, into) };
  const found = ownersOf(g, into);
  const bytes = (o: Owner): number => o.retainedBytes === 'unattributable' ? -1 : o.retainedBytes;
  return KINDS.map((kind) => ({ kind, owners: [...found.get(kind) ?? []].map((v) => ownerOf(g, reach, v)).sort((a, b) => bytes(b) - bytes(a)) }));
};

// Equality with the streamed digest is the proof, so the recorded sha256 needs no format of its own.
const manifestSchema = z.object({
  finalized: z.literal(true), checkpoints: z.array(z.object({ label: snapshotSchema.shape.label })),
  files: z.array(z.object({ file: z.string(), bytes: z.number().int().nonnegative(), sha256: z.string() })),
});

/** Each checkpoint heap of a finalized capture, refused before it is read when its bytes differ from the manifest's digest. */
const manifestSnapshots = async (directory: string): Promise<readonly { readonly label: string; readonly path: string }[]> => {
  const manifest = manifestSchema.parse(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')));
  return Promise.all(manifest.checkpoints.map(async ({ label }) => {
    const actual = await artifactDigest(directory, `${label}.heapsnapshot`);
    const recorded = manifest.files.find(({ file }) => file === actual.file);
    if (recorded?.sha256 !== actual.sha256 || recorded.bytes !== actual.bytes) throw new Error(`retention: ${actual.file} differs from its manifest`);
    return { label, path: join(directory, actual.file) };
  }));
};

/** Each closed owner the cleanup heap still holds: a retaining path to a held owner proves it survived. Map and Set entries
 *  record no edge, so an owner one holds, or a Map or Set owner however empty, is unprovable, never collected nor survived.
 *  A collected owner left no node, so it names nothing here. */
const uncollected = (owners: HeapOwners): readonly string[] => owners.flatMap(({ kind, owners: held }) => held.map((o) => {
  if ('holder' in o) return `${kind} survived, held by ${o.holder}: ${o.path.join(' ')}`;
  return o.path === null ? `${kind} unprovable: ${o.node} is still in the heap, but no recorded edge reaches it (Map and Set entries record none)`
    : `${kind} unprovable: ${o.node} is still reachable, but ${o.why}, so an empty one cannot be told from a full one: ${o.path.join(' ')}`;
}));

/** Each manifest-verified checkpoint heap's owners, largest first, saved beside the capture as heap.json; then the cleanup
 *  check: the cleanup heap must hold no closed owner. Heaps are read one at a time after the run, never by the client they measured. */
export const captureHeap = async (raw: string): Promise<readonly { readonly label: string; readonly owners: HeapOwners }[]> => {
  const directory = retentionDirectory(raw), snapshots = await manifestSnapshots(directory), report = [];
  // Without a cleanup heap nothing proves a closed owner collected: refused before any heap is read.
  if (!snapshots.some(({ label }) => label === 'cleanup')) throw new Error('retention: capture has no cleanup heap to prove its owners collected');
  for (const { label, path } of snapshots) report.push({ label, owners: heapOwners(JSON.parse(await readFile(path, 'utf8'))) });
  await writeFile(join(directory, 'heap.json'), `${JSON.stringify(report, null, JSON_INDENT)}\n`);
  // Saved first, so a failed check leaves every survivor's retaining path beside its capture.
  const kept = report.filter(({ label }) => label === 'cleanup').flatMap(({ owners }) => uncollected(owners));
  if (kept.length > 0) throw new Error(`retention: closed owners not proven collected by the cleanup heap:\n${kept.join('\n')}`);
  return report;
};
