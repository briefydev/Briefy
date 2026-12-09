// Where briefy will not offer to make a repo. Nothing guarded this before: `cd ~ && briefy` offered to
// `git init` the home directory and `git add -A` it (§27.1 row 1.33).
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INIT } from './budgets.js';
import { refusedInit, startsProject } from './refuse-init.js';

const home = mkdtempSync(join(tmpdir(), 'briefy-home-'));
const ok = { home, files: 3, cap: INIT.maxFiles };

describe('the folders briefy refuses to make a repo', () => {
  it('refuses home itself, the machine roots and a whole disk', () => {
    expect(refusedInit(home, ok)).toContain('your home folder');
    expect(refusedInit('/', ok)).toContain('belongs to the machine');
    expect(refusedInit('/Users', ok)).toContain('belongs to the machine');
    expect(refusedInit('/Volumes/Backup', ok)).toContain('a whole disk');
  });

  it("refuses home's own folders, and names the one it refused", () => {
    for (const dir of ['Documents', 'Desktop', 'Downloads', 'Library']) {
      mkdirSync(join(home, dir), { recursive: true });
      expect(refusedInit(join(home, dir), ok)).toContain(dir);
    }
  });

  it('allows an ordinary project folder inside home', () => {
    const project = join(home, 'Documents', 'site');
    mkdirSync(project, { recursive: true });
    expect(refusedInit(project, ok)).toBe(null);
  });

  // `canonicalPath` only rewrites the `/private` prefix, so a symlink into ~/Documents walked straight through.
  it('follows a symlink before deciding', () => {
    const target = join(home, 'Documents');
    mkdirSync(target, { recursive: true });
    const link = join(home, 'Docs');
    symlinkSync(target, link);
    expect(refusedInit(link, ok)).toContain('Documents');
  });

  // APFS is case-insensitive by default, so `~/documents` is the same directory.
  it.runIf(process.platform === 'darwin')('is case-blind where the filesystem is', () => {
    mkdirSync(join(home, 'Desktop'), { recursive: true });
    expect(refusedInit(join(home, 'desktop'), ok)).toContain('Desktop');
  });

  it('refuses a folder that syncs in the background, the common sync apps’ folders among them (the owner, 2026-11-30)', () => {
    for (const app of ['Dropbox', 'Nextcloud', 'SynologyDrive', 'Box', 'MEGA', 'Resilio Sync', 'Creative Cloud Files']) {
      const synced = join(home, app, 'work');
      mkdirSync(synced, { recursive: true });
      expect(refusedInit(synced, ok), app).toContain('syncs in the background');
    }
  });

  // The R20 case, kept with no open of the name: a home whose sync folder is a link elsewhere — the link is read.
  it('refuses a folder reached through a sync folder that is itself a link', () => {
    const own = mkdtempSync(join(tmpdir(), 'briefy-linked-home-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'briefy-cloud-'));
    mkdirSync(join(elsewhere, 'OneDrive', 'work'), { recursive: true });
    symlinkSync(join(elsewhere, 'OneDrive'), join(own, 'OneDrive'));
    expect(refusedInit(join(own, 'OneDrive', 'work'), { ...ok, home: own })).toContain('syncs in the background');
    expect(refusedInit(join(elsewhere, 'OneDrive', 'work'), { ...ok, home: own })).toContain('syncs in the background');
  });

  // `git add -A` writes a gitlink per nested repo and no `.gitmodules`: a broken repository nobody asked for.
  it('refuses a folder holding repos of its own, and names them', () => {
    const projects = join(home, 'Documents', 'projects');
    mkdirSync(projects, { recursive: true });
    const said = refusedInit(projects, { ...ok, nested: ['api/', 'web/', 'cli/', 'docs/'] });
    expect(said).toContain('4 repos of its own');
    expect(said).toContain('api/');
    expect(said).toContain('and 1 more');
  });

  // The owner, 2026-11-29: a person who drops files where no project lives is offered a new one, never a dead end —
  // and the folders Briefy keeps projects in hold many, so neither is one of them, while a project inside is.
  it('refuses the folders Briefy keeps projects in, and starts a project from every place no project lives but a synced one', () => {
    for (const root of [join(home, 'Movies', 'Briefy'), join(home, 'Briefy')]) {
      mkdirSync(join(root, 'Spring Sale'), { recursive: true });
      expect(refusedInit(root, ok)).toContain('Briefy keeps your projects here');
      expect(refusedInit(join(root, 'Spring Sale'), ok)).toBe(null);
    }
    mkdirSync(join(home, 'Downloads'), { recursive: true });
    const places = [home, join(home, 'Downloads'), '/Volumes/STICK', '/', join(home, 'Movies', 'Briefy'), join(home, 'Dropbox', 'work'), join(home, 'Movies', 'Briefy', 'Spring Sale')];
    expect(places.map((p) => startsProject(p, home))).toEqual([true, true, true, true, true, false, false]);
  });

  it('refuses a folder at or over the cap, and never asks for an exact count', () => {
    const project = join(home, 'Documents', 'huge');
    mkdirSync(project, { recursive: true });
    expect(refusedInit(project, { ...ok, files: INIT.maxFiles })).toContain(String(INIT.maxFiles));
    expect(refusedInit(project, { ...ok, files: INIT.maxFiles - 1 })).toBe(null);
  });
});
