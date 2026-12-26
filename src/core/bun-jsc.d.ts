// Only the engine sampler Briefy uses (`core/held-by.ts`): JavaScriptCore's own sampling profiler, which walks the
// thread's stack about once a millisecond while script runs, and hands back the stacks it took since the last read.
declare module 'bun:jsc' {
  export function fullGC(): number;
  export function generateHeapSnapshotForDebugging(): unknown;
  export function heapStats(): { readonly heapSize: number; readonly heapCapacity: number; readonly extraMemorySize: number; readonly objectCount: number; readonly objectTypeCounts: Readonly<Record<string, number>> };
  export function startSamplingProfiler(directory?: string): void;
  export function samplingProfilerStackTraces(): {
    readonly traces: readonly { readonly frames: readonly { readonly name: string; readonly sourceURL?: string | null; readonly line: number }[] }[];
  };
}
