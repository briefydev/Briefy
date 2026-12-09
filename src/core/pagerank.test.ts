import { describe, expect, it } from 'vitest';
import { pageRank } from './pagerank.js';

// Five nodes, a parallel pair (0→1 twice), a node pointing nowhere (4). The expected scores are networkx 3.2.1's own
// `_pagerank_python` on this graph as a MultiDiGraph (2026-10-03) — the algorithm aider's repo map calls.
const EDGES = [
  { from: 0, to: 1, weight: 1 },
  { from: 0, to: 2, weight: 2 },
  { from: 1, to: 2, weight: 1 },
  { from: 2, to: 0, weight: 1 },
  { from: 3, to: 2, weight: 3 },
  { from: 3, to: 4, weight: 1 },
  { from: 0, to: 1, weight: 0.5 },
];

const closeTo = (got: Float64Array, want: readonly number[]): void => {
  expect(got.length).toBe(want.length);
  want.forEach((w, i) => {
    expect(got[i]).toBeCloseTo(w, 4);
  });
};

describe('pageRank', () => {
  it('scores as networkx does, with nobody favoured', () => {
    closeTo(pageRank(5, EDGES, [0, 0, 0, 0, 0]), [0.363302, 0.170134, 0.382955, 0.037789, 0.04582]);
  });

  it('scores as networkx does when the walk restarts at the favoured nodes, and a dead end leads there too', () => {
    closeTo(pageRank(5, EDGES, [0, 0, 0, 2, 1]), [0.280542, 0.102197, 0.330049, 0.167715, 0.119497]);
  });

  it('is a distribution over the nodes, and an empty graph is none', () => {
    const scores = pageRank(3, [], [0, 1, 0]);
    expect(scores.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(scores[1]).toBeCloseTo(1, 6);
    expect(pageRank(0, [], [])).toHaveLength(0);
  });
});
