// Attribution is captured before handing the worker its input, not when a shared listener later emits.
import { err, ok } from '../core/result.js';
import type { NativeUsageSink } from '../core/native-usage.js';
import type { Progress, TaskRunnerOptions } from './legs.js';
import { rowSaved } from './row-news.js';
import { legTag } from './legs-usage.js';

export const nativeUsageFor = (o: Pick<TaskRunnerOptions, 'store' | 'bus'>, p: Progress): NativeUsageSink => {
  const attribution = { taskId: p.taskId, workerId: p.lease.worker.id, path: 'worker', role: p.role };
  return (observation) => {
    const saved = o.store.recordNativeUsage({ observation, attribution, ...legTag(p) });
    rowSaved(o.bus, p.taskId, saved);
    return saved.ok ? ok(undefined) : err(saved.error.message);
  };
};
