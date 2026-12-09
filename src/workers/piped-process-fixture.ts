// Child-process streams for protocol tests, without starting a binary.
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';

export class PipedProcess extends ChildProcess {
  override readonly stdin = new PassThrough();
  override readonly stdout = new PassThrough();
  override readonly stderr = new PassThrough();
  override exitCode: number | null = null;
}
