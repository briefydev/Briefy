import type { Reporter, TestModule } from 'vitest/node';

export default class VitestStartReporter implements Reporter {
  private readonly ran = new Set<string>();
  constructor(private readonly options: { readonly starts?: boolean } = {}) {}
  onTestRunStart(): void {
    this.ran.clear();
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
  /** A case skipped for its platform counts as green here, so the run says how many it left out. Not which are
   *  Linux's: a skip carries no reason. One short line, as a check's evidence keeps only the end of its output. */
  onTestRunEnd(testModules: readonly { readonly children: { readonly allTests: (state?: 'skipped') => Iterable<unknown> } }[]): void {
    const count = (state?: 'skipped'): number => testModules.reduce((n, m) => n + [...m.children.allTests(state)].length, 0);
    const skipped = count('skipped');
    if (skipped === 0) return;
    const elsewhere = process.platform === 'linux' ? '' : '; CI runs the Linux-only ones';
    process.stdout.write(`briefy-test-left-out ${String(skipped)} of ${String(count())} tests did not run on this machine (${process.platform})${elsewhere}\n`);
  }
}
