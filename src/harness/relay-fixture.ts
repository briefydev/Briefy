// Test-only: the LAN relay on a free local port, the keys every relay test uses, and a phone that seals its calls and
// opens its answers as the app does (R7: one start for all).
import { createServer } from 'node:http';
import { bodyOf } from '../browser/channel.js';
import { freshStore } from './fixture.js';
import { onceIn, type Once } from './once.js';
import { relayAnswer, relayPath, sealedAnswer, type DaemonDown, type RelayAnswer, type RelayCall } from '../core/relay.js';
import { runOf, type DialInput } from './relay-dial.js';
import { seal, sealContext, unseal } from '../core/seal.js';
import { startRelayStub, type RelayStub } from './relay-stub.js';

/** 32 zero bytes, as a seal key (base64url: 43 letters): fixed, so a failure reads the same twice. */
const ZERO_KEY_LETTERS = 43;
export const TEST_TOKENS = { daemonToken: 'd', phoneToken: 'p', sealKey: 'A'.repeat(ZERO_KEY_LETTERS) } as const;

/** The shared pass vector (relay cost, 2026-10-04): a test-only P-256 key's public half, as `PASS_KEY` takes it, and
 *  three passes it signed — good for `test-daemon` until 2100, expired, and for another daemon. Never deployed. */
export const PASS_VECTOR = {
  key: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE4QwHEAR3AcmTu2nnuetSjILW5WUfoqlua8JYknbAx0gCUTAveNfaEy_rcvAzyr85p9rcFCAnJx8SKTLlNgmViQ',
  daemon: 'test-daemon',
  valid: 'eyJ2IjoxLCJkIjoidGVzdC1kYWVtb24iLCJleHAiOjQxMDI0NDQ4MDAwMDB9.nNcXENMo56CXcx3RW383CNNcDbRpUOf21J8zd8LrR8cAQNXsTWqDLULsvhgnbhyZF6aNC0rCDN_Rs8kU2-Ly7g',
  expired: 'eyJ2IjoxLCJkIjoidGVzdC1kYWVtb24iLCJleHAiOjEwMDB9.2rbsqKGz5iotktRLIHeMqIZXc6aqmBIa2hcsgRKkvquMo5lHurJlCza6LAm7-EF5UcqER7x9eDCQBMuF0kC9rA',
  otherDaemon: 'eyJ2IjoxLCJkIjoib3RoZXItZGFlbW9uIiwiZXhwIjo0MTAyNDQ0ODAwMDAwfQ.fhU_xeeYwOxrwvJvqX3B7Humj9vwLuSZhLk5hh4BZ2Ioz4ixcQ1L3mSGtjOBI67YxUC1Gmy0MFG3zr81keeasA',
} as const;

/** A relay listening on 127.0.0.1; a test that cannot get one has nothing to test, so it throws. */
export const localRelay = async (): Promise<RelayStub> => {
  const stub = await startRelayStub({ host: '127.0.0.1', port: 0 });
  if (!stub.ok) throw new Error(stub.error);
  return stub.value;
};

/** One call from a test phone: sealed, posted, and its answer opened — or the relay's own error, said in the clear. */
export const phoneCall = async (url: string, id: string, call: { readonly id: string; readonly method: string; readonly params?: unknown; readonly at?: number }, key: string = TEST_TOKENS.phoneToken): Promise<RelayAnswer> => {
  const box = await seal(TEST_TOKENS.sealKey, sealContext.call(id), { ...call, at: call.at ?? Date.now() });
  const r = await fetch(`${url}${relayPath.call(id)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-briefy-key': key }, body: JSON.stringify({ id: call.id, box }) });
  if (!r.ok) return { id: call.id, error: `${String(r.status)} ${await r.text()}` };
  return openAnswer(id, call.id, sealedAnswer.safeParse(await r.json()));
};

const openAnswer = async (id: string, callId: string, got: ReturnType<typeof sealedAnswer.safeParse>): Promise<RelayAnswer> => {
  if (!got.success || got.data.box === undefined) return { id: callId, error: got.success ? (got.data.error ?? 'no answer') : 'not an answer' };
  const opened = await unseal(TEST_TOKENS.sealKey, sealContext.answer(id), got.data.box);
  const parsed = opened.ok ? relayAnswer.safeParse(opened.value) : null;
  return parsed?.success === true ? parsed.data : { id: callId, error: 'an answer that did not open' };
};

/** The watch words said down a daemon's socket, in order: true for `on`, false for `off`. */
export const watchesOf = (down: readonly DaemonDown[]): readonly boolean[] => down.flatMap((m) => (m.t === 'watch' ? [m.on] : []));

/** A daemon's memory of commands on a store of its own (scale step 6c), on a clock a case may set. */
export const commandMemory = (now?: () => number): Once => onceIn(freshStore(), now === undefined ? {} : { now });

const BODY_MAX = 65_536;
/** A gateway on a free port: every body it was sent, each answered as `answer` says. */
export const fakeGateway = async (answer: (body: string) => { readonly status: number; readonly text: string }): Promise<{ readonly url: string; readonly got: string[]; readonly close: () => void }> => {
  const got: string[] = [];
  const gateway = createServer((req, res) => {
    void bodyOf(req, BODY_MAX).then((body) => {
      got.push(body);
      const a = answer(body);
      res.statusCode = a.status;
      res.end(a.text);
    });
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const address = gateway.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${String(port)}`, got, close: () => gateway.close() };
};

/** What the daemon answers one call, driven without a relay at all. */
export const answerOf = async (i: Omit<DialInput, 'once'>, c: Omit<RelayCall, 'at'>): Promise<RelayAnswer> => (await runOf(i, c)).answer;
