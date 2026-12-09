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
}
