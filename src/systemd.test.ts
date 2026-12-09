import { describe, expect, it } from 'vitest';
import { unitFor } from './systemd.js';

describe('the systemd --user unit', () => {
  it('starts the daemon at login, restarts it when it dies, and keeps the log where the CLI tails it', () => {
    const unit = unitFor({ program: ['/usr/bin/node', '/opt/briefy/daemon.js'], cwd: '/home/dev/repo', log: '/home/dev/.briefy/daemon.log' });
    expect(unit).toContain('ExecStart=/usr/bin/node /opt/briefy/daemon.js');
    expect(unit).toContain('WorkingDirectory=/home/dev/repo');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('StandardOutput=append:/home/dev/.briefy/daemon.log');
    expect(unit).toContain('WantedBy=default.target');
    // Scale step 4 (untested on Linux): an update's successor is systemd's; a stop ends the daemon alone, so the room
    // holder runs on; one worker killed for memory leaves the unit up.
    for (const line of ['Environment="BRIEFY_SUPERVISOR=systemd"', 'KillMode=process', 'OOMPolicy=continue']) expect(unit).toContain(line);
  });
});
