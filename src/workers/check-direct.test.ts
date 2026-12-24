// What the system's record of a check's run says it tried around its door.
import { describe, expect, it } from 'vitest';
import { triedOnLinux, triedOnMac } from './check-direct.js';

const AT = '2026-12-24 17:14:30.338459+0530', ENDED = Date.parse(AT) + 1;
const logged = (...said: readonly string[]): string => [...said.map((m) => JSON.stringify({ timestamp: AT, eventMessage: `${m}\nbriefy-check-door:47010:` })), '{"count":1,"finished":1}', ''].join('\n');
const counters = (noRoutes: number, noPorts: number): string => ['Ip: Forwarding OutNoRoutes ReasmOKs', `Ip: 2 ${String(noRoutes)} 0`, 'Udp: InDatagrams NoPorts', `Udp: 4 ${String(noPorts)}`, ''].join('\n');

describe('what a check tried around its door', () => {
  it('is each port of another machine the macOS sandbox refused, once, in order', () => {
    expect(triedOnMac(logged('Sandbox: curl(1) deny(1) network-outbound /private/var/run/mDNSResponder', 'Sandbox: curl(1) deny(1) network-outbound remote:*:443', '2 duplicate reports for Sandbox: curl(1) deny(1) network-outbound remote:*:443', 'Sandbox: curl(2) deny(1) network-outbound remote:*:80'), ENDED))
      .toBe('it tried to connect to another machine directly, on port 80, 443');
  });

  it('is a look-up where only that was refused, and nothing for any other record', () => {
    expect(triedOnMac(logged('Sandbox: node(1) deny(1) network-outbound /private/var/run/mDNSResponder'), ENDED)).toBe('a name look-up it made itself was refused (one of localhost counts)');
    expect([triedOnMac(logged('Sandbox: node(1) deny(1) network-outbound', 'Sandbox: node(1) deny(1) network-bind local:*:80'), ENDED), triedOnMac(logged(), ENDED), triedOnMac('', ENDED)]).toEqual([null, null, null]);
  });

  it('is nothing of a run that had the same door after this one ended', () => {
    const line = logged('Sandbox: curl(1) deny(1) network-outbound remote:*:80');
    expect([triedOnMac(line, ENDED - 2), triedOnMac(line, ENDED)]).toEqual([null, 'it tried to connect to another machine directly, on port 80']);
  });

  it('is what found no route in the run’s own network on Linux, or a look-up at a resolver of this machine', () => {
    const local = 'nameserver 127.0.0.53\n', other = 'nameserver 10.0.0.2\n';
    expect(triedOnLinux(counters(3, 1), local)).toBe('it tried to reach an address outside its own network directly');
    expect(triedOnLinux(counters(0, 2), local)).toBe('it sent a local datagram nothing received, as a name look-up it makes itself does');
    // How often is not said: a failure is told from the last by its words.
    expect(triedOnLinux(counters(9, 0), local)).toBe(triedOnLinux(counters(3, 1), local));
    expect([triedOnLinux(counters(0, 2), other), triedOnLinux(counters(0, 0), local), triedOnLinux('', local)]).toEqual([null, null, null]);
  });
});
