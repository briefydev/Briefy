// PageRank over a weighted directed graph, personalised (Brin & Page, 1998): each node's share of a walk that follows
// its out-edges by weight and, with probability 1 − DAMPING at every step — and always from a node that points
// nowhere — starts again at a node drawn from `personal`. Read as networkx's `pagerank` reads it, which is what aider's
// repo map calls, with the one vector for its restarts and its dead ends (`repomap.py`, Aider-AI/aider at 5dc9490b):
// damping 0.85, a uniform start, stopped once a round moves the scores by under a millionth a node, or after 100.
// The repo map's (task row 52); `pagerank.test.ts` holds it to networkx's own numbers.

export type Edge = { readonly from: number; readonly to: number; readonly weight: number };

const DAMPING = 0.85;
const TOLERANCE = 1e-6;
const ROUNDS = 100;

type Walk = { readonly edges: readonly Edge[]; readonly out: Float64Array; readonly restart: Float64Array };

/** `personal`, summing to one; all zeros — nobody favoured — is uniform. */
const restartsOf = (nodes: number, personal: readonly number[]): Float64Array => {
  const total = personal.reduce((a, b) => a + b, 0);
  return Float64Array.from({ length: nodes }, (_, i) => (total > 0 ? (personal[i] ?? 0) / total : 1 / nodes));
};

/** One step of the walk from the scores `x`. */
const walked = (x: Float64Array, w: Walk): Float64Array => {
  let stuck = 0;
  w.out.forEach((weight, v) => {
    if (weight === 0) stuck += x[v] ?? 0;
  });
  const next = w.restart.map((r) => (DAMPING * stuck + 1 - DAMPING) * r);
  for (const e of w.edges) {
    const total = w.out[e.from] ?? 0;
    if (total > 0) next[e.to] = (next[e.to] ?? 0) + (DAMPING * (x[e.from] ?? 0) * e.weight) / total;
  }
  return next;
};

/** Each node's score, the scores summing to one. Parallel edges add, as a multigraph's do. */
export const pageRank = (nodes: number, edges: readonly Edge[], personal: readonly number[]): Float64Array => {
  if (nodes === 0) return new Float64Array(0);
  const out = new Float64Array(nodes);
  for (const e of edges) out[e.from] = (out[e.from] ?? 0) + e.weight;
  const w: Walk = { edges, out, restart: restartsOf(nodes, personal) };
  let x: Float64Array = new Float64Array(nodes).fill(1 / nodes);
  for (let round = 0; round < ROUNDS; round += 1) {
    const next = walked(x, w);
    const moved = next.reduce((sum, v, i) => sum + Math.abs(v - (x[i] ?? 0)), 0);
    x = next;
    if (moved < nodes * TOLERANCE) break;
  }
  return x;
};
