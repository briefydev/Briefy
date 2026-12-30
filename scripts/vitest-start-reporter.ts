import { spawn } from 'node:child_process';
import type { Reporter, TestModule, TestRunEndReason } from 'vitest/node';

const TICK_MS = 1000;
const TICKS_PER_START = 10;
const MS_PER_S = 1000;

/** The longest wait of one kind in a run, and when it ended: CI's log lines carry the same UTC clock. */
class Longest {
  private ms = 0;
  private at = new Date();
  see(ms: number): void {
    if (ms <= this.ms) return;
    this.ms = ms;
    this.at = new Date();
  }
  said(): string {
    return `${(this.ms / MS_PER_S).toFixed(1)}s (${this.at.toLocaleTimeString('en-GB', { timeZone: 'UTC' })} UTC)`;
  }
}

/** **Whether the machine stood still while the tests ran**: how late a one-second timer of the runner's own process
 *  came, and how long a program that does nothing took from its start to its end. */
class Stalls {
  private readonly late = new Longest();
  private readonly start = new Longest();
  private readonly timer: NodeJS.Timeout;
  private last = performance.now();
  private ticks = 0;
  /** When the program now running was started; one at a time, so a slow machine is not given more to do. */
  private started: number | null = null;
  constructor() {
    this.timer = setInterval(() => { this.tick(); }, TICK_MS);
    this.timer.unref();
    this.probe();
  }
  /** Fixed in shape, with every number a time: two runs that fail alike still compare as alike (`check-words.ts unclocked`). */
  end(): string {
    clearInterval(this.timer);
    this.sinceTick();
    this.sinceStart();
    return `briefy-test-stalls longest timer delay ${this.late.said()}, longest process start ${this.start.said()}\n`;
  }
  private tick(): void {
    this.sinceTick();
    this.last = performance.now();
    this.ticks += 1;
    if (this.ticks % TICKS_PER_START === 0) this.probe();
  }
  private sinceTick(): void {
    this.late.see(performance.now() - this.last - TICK_MS);
  }
  private sinceStart(): void {
    if (this.started !== null) this.start.see(performance.now() - this.started);
  }
  private probe(): void {
    if (this.started !== null) return;
    this.started = performance.now();
    const over = (): void => {
      this.sinceStart();
      this.started = null;
    };
    spawn('true', { stdio: 'ignore' }).once('exit', over).once('error', over).unref();
  }
}

type Counted = { readonly children: { readonly allTests: (state?: 'skipped') => Iterable<unknown> } };

export default class VitestStartReporter implements Reporter {
  private readonly ran = new Set<string>();
  private stalls: Stalls | undefined;
  constructor(private readonly options: { readonly starts?: boolean } = {}) {}
  onTestRunStart(): void {
    this.ran.clear();
    this.stalls?.end();
    this.stalls = new Stalls();
  }
  onTestModuleStart(testModule: Pick<TestModule, 'relativeModuleId'>): void {
    if (this.options.starts === true) process.stdout.write(`start ${testModule.relativeModuleId}\n`);
  }
  onTestCaseReady(testCase: { readonly module: Pick<TestModule, 'relativeModuleId'> }): void {
    if (this.ran.has(testCase.module.relativeModuleId)) return;
    this.ran.add(testCase.module.relativeModuleId);
    process.stdout.write(`briefy-test-ran ${testCase.module.relativeModuleId}\n`);
  }
  onTestModuleEnd(testModule: Pick<TestModule, 'relativeModuleId' | 'state'>): void {
    if (!this.ran.has(testModule.relativeModuleId) && testModule.state() === 'failed') process.stdout.write(`briefy-test-setup ${testModule.relativeModuleId}\n`);
  }
  onTestRunEnd(testModules: readonly Counted[], _errors?: readonly unknown[], reason?: TestRunEndReason): void {
    const stalled = this.stalls?.end();
    this.stalls = undefined;
    if (reason === 'failed' && stalled !== undefined) process.stdout.write(stalled);
    this.leftOut(testModules);
  }
  /** A case skipped for its platform counts as green here, so the run says how many it left out. Not which are
   *  Linux's: a skip carries no reason. One short line, as a check's evidence keeps only the end of its output. */
  private leftOut(testModules: readonly Counted[]): void {
    const count = (state?: 'skipped'): number => testModules.reduce((n, m) => n + [...m.children.allTests(state)].length, 0);
    const skipped = count('skipped');
    if (skipped === 0) return;
    const elsewhere = process.platform === 'linux' ? '' : '; CI runs the Linux-only ones';
    process.stdout.write(`briefy-test-left-out ${String(skipped)} of ${String(count())} tests did not run on this machine (${process.platform})${elsewhere}\n`);
  }
}
