// Test-only: a ToolContext every tool test needs (R7: one place for the boilerplate).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBus, type Stamped } from '../core/events.js';
import { noTasks } from '../harness/fixture.js';
import { createCurator } from '../memory/curator.js';
import { openStore } from '../memory/store.js';
import { err, ok } from '../core/result.js';
import type { ToolContext } from './types.js';

/** A test's model door: nothing answers, and the tool says so. */
const noModel: ToolContext['sealed'] = () => Promise.resolve(err('no model in this test'));
const noEye: ToolContext['zoom'] = () => Promise.resolve(err('no model in this test'));

export const toolCtx = (cwd: string = process.cwd(), existing?: Pick<ToolContext, 'store' | 'bus' | 'curator'>): ToolContext => {
  const opened = existing === undefined ? openStore(':memory:') : { ok: true as const, value: existing.store };
  if (!opened.ok) throw opened.error;
  const store = opened.value;
  const bus = existing?.bus ?? createBus();
  return { cwd, repo: cwd, bus, store, curator: existing?.curator ?? createCurator(store, bus), tasks: noTasks, turnId: 't1', turnKind: 'chat', ask: (_text, options) => Promise.resolve(options[0] ?? 'yes'), file: (line) => Promise.resolve(`→ implement #1: ${line}`), command: (line) => Promise.resolve(ok(`ran ${line}`)), sealed: noModel, zoom: noEye, cheap: noModel };
};

/** A tool context on a fresh folder of its own, and every event its bus says, kept in order (task row 99). */
export const watchedCtx = (name: string): { readonly dir: string; readonly ctx: ToolContext; readonly events: Stamped[] } => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  const ctx = toolCtx(dir);
  const events: Stamped[] = [];
  ctx.bus.subscribe((e) => events.push(e));
  return { dir, ctx, events };
};
