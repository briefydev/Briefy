import { describe, expect, it } from 'vitest';
import { plistFor } from './launchd.js';

describe('launchd plist', () => {
  it('starts the daemon at login and again only when it fails, in the repo, logging to the daemon log', () => {
    const plist = plistFor({ program: ['/usr/local/bin/node', '/opt/briefy/daemon.js'], cwd: '/Users/me/repo', log: '/Users/me/.briefy/daemon.log' });
    // A daemon that idled out exits 0: KeepAlive true started it again at once, so an installed one never went.
    expect(plist).toContain('<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>');
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).toContain('<array><string>/usr/local/bin/node</string><string>/opt/briefy/daemon.js</string></array>');
    expect(plist).toContain('<key>WorkingDirectory</key><string>/Users/me/repo</string>');
    expect(plist).toContain('dev.briefy.daemon');
    // An update's successor is launchd's to start (scale step 4): the daemon says it runs under it, and is let back soon.
    expect(plist).toContain('<key>BRIEFY_SUPERVISOR</key><string>launchd</string>');
    expect(plist).toContain('<key>ThrottleInterval</key><integer>2</integer>');
  });
});
