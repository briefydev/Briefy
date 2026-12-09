import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { freshStore } from '../harness/fixture.js';

describe('transaction completion hooks', () => {
  it('publishes nested committed callbacks only after the outer commit', () => {
    const store = freshStore(), said: string[] = [];
    const outer = store.transaction(() => {
      const inner = store.transaction(() => store.addTask('work', 'implement'), () => { said.push('child'); }, () => { said.push('child rollback'); });
      expect(inner.ok).toBe(true);
      expect(said).toEqual([]);
      return ok(undefined);
    }, () => { said.push('outer'); }, () => { said.push('outer rollback'); });
    expect(outer.ok).toBe(true);
    expect(said).toEqual(['child', 'outer']);
    store.close();
  });

  it.each([
    { name: 'notifies inner and outer failures once each without publishing', childRefuses: true },
    { name: 'rolls a successful nested write back once when its outer transaction refuses', childRefuses: false },
  ])('$name', ({ childRefuses }) => {
    const store = freshStore(), committed: string[] = [], rolledBack: string[] = [];
    const outer = store.transaction(() => {
      const inner = store.transaction(() => childRefuses ? err(new Error('inner refused')) : store.addTask('work', 'implement'), () => { committed.push('child'); }, () => { rolledBack.push('child'); });
      expect(inner.ok).toBe(!childRefuses);
      return err(new Error('outer refused'));
    }, () => { committed.push('outer'); }, () => { rolledBack.push('outer'); });
    expect(outer.ok).toBe(false);
    expect(committed).toEqual([]);
    if (childRefuses) expect(rolledBack).toEqual(['child', 'outer']);
    else {
      expect(rolledBack.filter((id) => id === 'child')).toHaveLength(1);
      expect(rolledBack.filter((id) => id === 'outer')).toHaveLength(1);
      expect(store.tasks()).toEqual(ok([]));
    }
    store.close();
  });
});
