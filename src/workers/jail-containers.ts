// A container daemon, kept out of the jail (rooms P1b, task row 4; the reference's D11). The daemon is a second
// machine with the developer's rights — root, on Linux — reached through one socket: a jailed process that can talk to
// it runs anything, anywhere, and the jail around it means nothing (Pillar found it in three vendors' sandboxes at
// once, 2026-07). On macOS the jail's closed network already stops a unix socket, and `~/.docker` is a secret — but that
// is an accident of two other rules, and the next rule that opens a socket would undo it. So the sockets are denied by
// name, their homes are secrets, and the clients that speak to them are refused where they stand: said, every jail.
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where a container runtime keeps the socket it answers on, outside a home. */
const SOCKETS: readonly string[] = ['/var/run/docker.sock', '/run/docker.sock', '/var/run/podman/podman.sock', '/run/podman/podman.sock'];

/** Where a runtime's VM keeps its socket and state under a home: Colima, OrbStack, Rancher Desktop, Lima, Podman. */
export const CONTAINER_HOMES: readonly string[] = ['.colima', '.orbstack', '.rd', '.lima', '.local/share/containers'];

/** The clients that speak to them, where an install puts them. */
const CLIENTS: readonly string[] = ['docker', 'podman', 'colima', 'nerdctl', 'limactl'];
const BINS: readonly string[] = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/Applications/Docker.app/Contents/Resources/bin'];

/** Every path the jail refuses a container runtime by: its sockets, and its clients — each as written, and as the
 *  kernel resolves it (`real`), because a rule for a link matches nothing. */
export const containerPaths = (real: (path: string) => string, home: string = homedir()): { readonly sockets: readonly string[]; readonly clients: readonly string[] } => {
  const sockets = [...SOCKETS, ...CONTAINER_HOMES.map((d) => join(home, d, 'docker.sock'))];
  const clients = BINS.flatMap((bin) => CLIENTS.map((name) => join(bin, name)));
  const both = (paths: readonly string[]): readonly string[] => [...new Set([...paths, ...paths.map(real)])];
  return { sockets: both(sockets), clients: both(clients) };
};
