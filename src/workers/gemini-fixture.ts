// Gemini CLI itself in a test: each release on the PATH as `gemini-<version>`, and a model that asks for one command.
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { onPath } from '../providers/cli-bins.js';
import { listenLocal } from './env.js';
import { needs } from './jail-fixture.js';

const USAGE = { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 };
const reply = (part: unknown): string => JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: USAGE });

/** That release of Gemini, without which the test is skipped. */
export const installedGemini = (ctx: Parameters<typeof needs>[0], version: string): string => {
  const file = onPath(`gemini-${version}`);
  needs(ctx, { [`Gemini CLI ${version} on the PATH as gemini-${version}`]: file !== null });
  return file ?? '';
};

/** A stand-in for Gemini's API that has the model run `command` once in each run and then stop. `sent`: what each request held.
 *  What Gemini asks without a stream, such as which model to use, has to be JSON: it tries again for a minute where it is not. */
export const modelRunning = async (command: string): Promise<{ readonly port: number; readonly sent: readonly string[]; readonly close: () => void }> => {
  const sent: string[] = [], server = createServer((req, res) => {
    void text(req).then((body) => {
      sent.push(body);
      const ran = body.includes('"functionResponse"'), said = reply(ran ? { text: 'done' } : { functionCall: { name: 'run_shell_command', args: { command } } });
      if (req.url?.includes('stream') === true) res.setHeader('content-type', 'text/event-stream').end(`data: ${said}\n\n`);
      else res.setHeader('content-type', 'application/json').end(reply({ text: '{}' }));
    });
  });
  const port = await listenLocal(server);
  return { port, sent, close: () => { server.closeAllConnections(); server.close(); } };
};
