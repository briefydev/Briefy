// Child-process streams for protocol tests, without starting a binary.
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';

export class PipedProcess extends ChildProcess {
  override readonly stdin = new PassThrough();
  override readonly stdout = new PassThrough();
  override readonly stderr = new PassThrough();
  override exitCode: number | null = null;
}

/** One that ends when it is told to, as a CLI does that has nothing left to finish. */
export class EndedProcess extends PipedProcess {
  override kill(): boolean {
    this.exitCode = 0;
    this.stdout.end(); this.stderr.end();
    this.emit('exit', 0, null); this.emit('close', 0);
    return true;
  }
}
