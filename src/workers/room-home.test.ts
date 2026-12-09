import { lstatSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { commitAll, NO_RULES, tempDir, tempRepo } from './fixture.js';
import { carriedInto, keptIn, roomHome, roomWord, writeInstructionsTo, writeMade } from './room-home.js';
import { writeRulesFiles } from './rules-files.js';

const RULES = { ...NO_RULES, rules: '- a compiled rule' };

const count = (text: string, part: string): number => text.split(part).length - 1;

/** A repo keeping `name` as `text`, with Briefy's rules written into its checkout. */
const keeping = async (name: string, text: string): Promise<string> => {
  const repo = await tempRepo();
  writeFileSync(join(repo, name), text);
  commitAll(repo, 'the repo’s own notes');
  await writeRulesFiles(RULES, repo, 'x');
  return repo;
};

// Row 52: a room whose CLI is told its folder is untrusted reads the repo's instructions through the room's own home. It
// carried the first file of its names that was there — under Briefy's names always Briefy's compiled copy, written over
// the repo's — so the repo's own text never reached the room.
describe('a room’s instructions carried from its checkout', () => {
  it('hold the repo’s own text and Briefy’s rules once, whichever of the names each is under', async () => {
    const repo = await keeping('AGENTS.md', '# the repo’s own notes\n');
    const [home, own] = [await tempDir(), await tempDir()];
    writeFileSync(join(own, 'GEMINI.md'), 'mine');
    writeInstructionsTo(join(home, 'GEMINI.md'), join(own, 'GEMINI.md'), { cwd: repo, names: ['GEMINI.md', 'AGENTS.md'], home });
    const carried = readFileSync(join(home, 'GEMINI.md'), 'utf8');
    expect(carried.startsWith('mine\n\n')).toBe(true);
    expect(count(carried, '# the repo’s own notes')).toBe(1);
    expect(count(carried, '- a compiled rule')).toBe(1);
    expect(carried.endsWith(ROOM_BROWSER_NOTE)).toBe(true);
  });

  it('bring Briefy’s rules once beside a file the repo keeps under a name Briefy never writes', async () => {
    const repo = await keeping('QWEN.md', '# the repo’s notes for its own CLI\n');
    const home = await tempDir();
    writeInstructionsTo(join(home, 'QWEN.md'), join(home, 'none.md'), { cwd: repo, names: ['QWEN.md', 'AGENTS.md'], home });
    const carried = readFileSync(join(home, 'QWEN.md'), 'utf8');
    expect(count(carried, '# the repo’s notes for its own CLI')).toBe(1);
    expect(count(carried, '- a compiled rule')).toBe(1);
  });

  // Task row 122: a switch says where the chat and the work stand in the room's word, never in the chat itself.
  it('end on what a switch carried into the home, after Briefy’s browser, at every opening', async () => {
    const repo = await keeping('AGENTS.md', '# notes\n');
    const home = await tempDir();
    expect(roomWord(home)).toBe(ROOM_BROWSER_NOTE);
    carriedInto(home, 'This chat began in another CLI.');
    writeInstructionsTo(join(home, 'AGENTS.md'), join(home, 'none.md'), { cwd: repo, names: ['AGENTS.md'], home });
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8').endsWith(`${ROOM_BROWSER_NOTE}\n\nThis chat began in another CLI.`)).toBe(true);
    expect(roomWord(home)).toBe(`${ROOM_BROWSER_NOTE}\n\nThis chat began in another CLI.`);
  });
});

/** A room's home as the pool makes one, in Briefy's own home: the folders down from it are the agent's to replace. */
const roomHomeAt = (name: string): string => roomHome({ vendorHome: null, workerId: `${name}-${String(process.pid)}-${String(Math.random()).slice(2, 8)}` }).home;

/** A folder outside every room, holding one file the room's agent would like Briefy to write over. */
const outside = async (): Promise<{ readonly dir: string; readonly file: string }> => {
  const dir = await tempDir();
  writeFileSync(join(dir, 'victim'), 'yours');
  return { dir, file: join(dir, 'victim') };
};

// Row 121: the room's agent writes its home, and a link it left there took the daemon's next start with it — a write of
// Briefy's over the file it named, outside the jail, and a read of that file into the room.
describe('Briefy’s own files in a room’s home', () => {
  it('are written as the room’s own, never through a link left in their place or in a folder’s on the way', async () => {
    const away = await outside();
    const home = roomHomeAt('room-links');
    symlinkSync(away.file, join(home, 'config.json'));
    symlinkSync(away.dir, join(home, 'conf'));
    writeMade(join(home, 'config.json'), '{"a":1}');
    writeMade(join(home, 'conf', 'deep', 'x.json'), '{}');
    expect([readFileSync(away.file, 'utf8'), readdirSync(away.dir)]).toEqual(['yours', ['victim']]);
    expect([lstatSync(join(home, 'config.json')).isFile(), lstatSync(join(home, 'conf')).isDirectory()]).toEqual([true, true]);
    expect(readFileSync(join(home, 'config.json'), 'utf8')).toBe('{"a":1}');
  });

  it('make the home itself a folder again where a link took its place', async () => {
    const away = await outside();
    const home = roomHomeAt('room-swap');
    rmSync(home, { recursive: true });
    symlinkSync(away.dir, home);
    roomHome({ vendorHome: null, workerId: basename(home) });
    expect([lstatSync(home).isDirectory(), readdirSync(away.dir)]).toEqual([true, ['victim']]);
  });

  it('carry no text of a file outside the room into its instructions through a link left in the carried word’s place', async () => {
    const away = await outside();
    writeFileSync(away.file, 'yours alone');
    const home = await tempDir();
    symlinkSync(away.file, join(home, 'briefy-carried.md'));
    writeInstructionsTo(join(home, 'AGENTS.md'), join(home, 'none.md'), { cwd: await tempDir(), names: [], home });
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).not.toContain('yours alone');
    expect(roomWord(home)).toBe(ROOM_BROWSER_NOTE);
  });

  it('are read only where the room keeps them itself: a link left in a kept file’s place reads as nothing', async () => {
    const away = await outside();
    writeFileSync(away.file, '{"token":"yours"}');
    const home = await tempDir();
    symlinkSync(away.file, join(home, 'settings.json'));
    writeFileSync(join(home, 'kept.json'), '{"model":"m"}');
    expect([keptIn(join(home, 'settings.json')), keptIn(join(home, 'kept.json'))]).toEqual([{}, { model: 'm' }]);
  });
});
