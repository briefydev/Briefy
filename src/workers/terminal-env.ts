// The environment of the terminal a line was typed in, held for the work that line asks for. It stays in the daemon's
// memory: printed, copied or made into JSON, one of these shows no variable, so no row, event or log line can hold a value.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const NUL = '\0';
/** What a process can be started with: anything else never came from one. */
const startable = z.record(
  z.string().refine((name) => name !== '' && !name.includes('=') && !name.includes(NUL)),
  z.string().refine((value) => !value.includes(NUL)),
);

export class TerminalEnvironment {
  readonly #variables: Readonly<Record<string, string>>;

  private constructor(variables: Readonly<Record<string, string>>) {
    this.#variables = variables;
  }

  /** The environment as a client sent it (`env.shell`); undefined where it is none. */
  static from(sent: unknown): TerminalEnvironment | undefined {
    const read = startable.safeParse(sent);
    return read.success ? new TerminalEnvironment(read.data) : undefined;
  }

  /** The variables themselves, for the process started with them and for nothing else. */
  variables(): Readonly<Record<string, string>> {
    return { ...this.#variables };
  }

  /** Whether `other` holds the same variables with the same values: a terminal that connects again sends them anew. */
  sameAs(other: TerminalEnvironment): boolean {
    return isDeepStrictEqual(this.#variables, other.#variables);
  }
}
