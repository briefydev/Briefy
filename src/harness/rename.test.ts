// Task row 66: `/rename` writes your name for a worker on its row and says it on the bus in one call, shows what it is
// when typed alone, and gives the number back when given the number.
import { describe, expect, it } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { seedStore } from '../memory/fixture.js';
import { taskIn, type Store } from '../memory/store.js';
import { renameSaid } from './rename.js';

const filed = (store: Store, brief: string): string => {
  const id = store.addTask(brief, 'implement');
  if (!id.ok) throw id.error;
  return id.value;
};

const rig = (): { readonly store: Store; readonly heard: Stamped[]; readonly say: (words: string) => ReturnType<typeof renameSaid> } => {
  const store = seedStore([]);
  const bus = createBus();
  const heard: Stamped[] = [];
  bus.subscribe((e) => heard.push(e));
  return { store, heard, say: (words) => renameSaid({ store, bus }, words.split(' ')) };
};

const nameOn = (store: Store, id: string): string => taskIn(store, id)?.name ?? '';

describe('/rename <task> <name>', () => {
  it('writes the name on the row and says it on the bus, once', () => {
    const r = rig();
    const id = filed(r.store, 'check if the profile was accepted');
    expect(r.say(`${id} eth check`)).toEqual({ ok: true, value: `#${id} is now eth-check` });
    expect(nameOn(r.store, id)).toBe('eth-check');
    expect(r.heard.map((e) => (e.type === 'task.renamed' ? `${e.taskId}=${e.name}` : e.type))).toEqual([`${id}=eth-check`]);
    // The same name again changes nothing, and says nothing on the bus.
    expect(r.say(`#${id} eth-check`)).toEqual({ ok: true, value: `#${id} is already eth-check` });
    expect(r.heard).toHaveLength(1);
  });

  it('typed alone says the name, or a free one to take, and changes nothing', () => {
    const r = rig();
    const plain = filed(r.store, 'fix the flaky timer test');
    const greeted = filed(r.store, 'hi');
    expect(r.say(plain)).toEqual({ ok: true, value: `#${plain} has no name · /rename ${plain} fix-flaky-timer-test would name it` });
    expect(r.say(greeted)).toEqual({ ok: true, value: `#${greeted} has no name · /rename ${greeted} <name> gives it one` });
    r.say(`${plain} timer`);
    expect(r.say(plain)).toEqual({ ok: true, value: `#${plain} is timer · /rename ${plain} <name> changes it · /rename ${plain} #${plain} gives back its number` });
    expect(r.heard).toHaveLength(1);
  });

  it('given its own number, gives the number back', () => {
    const r = rig();
    const id = filed(r.store, 'a task');
    r.say(`${id} named`);
    expect(r.say(`${id} #${id}`)).toEqual({ ok: true, value: `#${id} is #${id} again` });
    expect(nameOn(r.store, id)).toBe('');
    expect(r.say(`${id} ${id}`)).toEqual({ ok: true, value: `#${id} has no name` });
    expect(r.heard.map((e) => (e.type === 'task.renamed' ? e.name : e.type))).toEqual(['named', '']);
  });

  it('refuses a name another worker here goes by, whatever its case — until that one leaves the crew', () => {
    const r = rig();
    const first = filed(r.store, 'one');
    const second = filed(r.store, 'two');
    r.say(`${first} ETH`);
    expect(r.say(`${second} eth`)).toEqual({ ok: false, error: `#${first} here already goes by eth` });
    r.store.updateTask(first, { dismissedAt: 1 });
    expect(r.say(`${second} eth`)).toEqual({ ok: true, value: `#${second} is now eth` });
  });

  it('refuses what a name cannot be, and a task that is not here', () => {
    const r = rig();
    const id = filed(r.store, 'a task');
    expect(r.say(`${id} 142`).ok).toBe(false);
    expect(r.say(`${id} all`).ok).toBe(false);
    expect(r.say(`${id} ${'x'.repeat(25)}`).ok).toBe(false);
    expect(r.say('99 eth')).toEqual({ ok: false, error: 'no task #99 here' });
    expect(r.say('eth-chek ok')).toEqual({ ok: false, error: 'no worker here goes by eth-chek' });
    expect(r.heard).toHaveLength(0);
  });
});
