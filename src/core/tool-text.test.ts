import { describe, expect, it } from 'vitest';
import { toolText } from './tool-text.js';

describe('a tool’s answer as the model reads it', () => {
  it('is its words as they are, its facts ahead of its text, and JSON for the rest', () => {
    expect(['a "b"\nc', '', { path: 'a.ts', text: '1: x\n2: y' }, { text: 'only' }, { files: ['a'] }, [1], undefined].map(toolText))
      .toEqual(['a "b"\nc', '(no output)', '{"path":"a.ts"}\n1: x\n2: y', 'only', '{"files":["a"]}', '[1]', '(no output)']);
  });
});
