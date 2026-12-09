import { describe, expect, it } from 'vitest';
import { examplesOf, splitOf } from './picker-data.js';

describe('the picker\'s training data', () => {
  it('makes one example a step — the goal, the page, the steps so far and the elements, then the step — and skips a line that is no plan', () => {
    const line = JSON.stringify({ at: 1, goal: 'add milk', where: 'https://app.example/list', tree: 'textbox "New item" [e1]\nbutton "Add" [e2]', text: '', steps: [{ step: 'type', ref: 'e1', text: 'milk' }, { step: 'click', ref: 'e2' }] });
    const all = examplesOf([line, 'not json', '{"goal": 1}']);
    expect(all).toHaveLength(2);
    expect(all[1]?.prompt).toBe('Goal: add milk\nPage: https://app.example/list\nDone so far:\n- {"step":"type","ref":"e1","text":"milk"}\nElements:\ntextbox "New item" [e1]\nbutton "Add" [e2]\nNext step:');
    expect(all[1]?.completion).toBe('{"step":"click","ref":"e2"}');
    expect(splitOf(Array.from({ length: 20 }, () => all[0] ?? { prompt: '', completion: '' })).valid).toHaveLength(2);
  });
});
