// `npm run skills:check` (T26): the skills for other coding agents, held to their rules — each SKILL.md has its
// frontmatter with a name and a description that says Use when / NOT for / Chain, is under 300 lines, reaches for
// no `../`; and the three hosts' plugin manifests (`.<host>-plugin/plugin.json`) carry the one version `skills/VERSION` holds and serve
// `briefy mcp`. Exit 1 with every
// finding listed, so a wrong skill never ships in a plugin the hosts read.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const SKILLS = join(root, 'skills');
const MAX_LINES = 300;
/** The hosts' plugin folders at the root: `.<host>-plugin/`, three of them. */
const HOSTS = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^\.[a-z]+-plugin$/u.test(d.name)).map((d) => d.name).sort();
const HOST_COUNT = 3;
const SAYS = ['Use when', 'NOT for', 'Chain'];
const findings = [];

const frontmatter = (text) => {
  const m = /^---\n([\s\S]*?)\n---\n/u.exec(text);
  if (m === null) return null;
  const fields = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return fields;
};

/** What is wrong with a skill's frontmatter: none, a name that is not the folder's, a description that leaves a word out. */
const frontmatterFindings = (name, fm) => {
  if (fm === null) return [`${name}: no frontmatter`];
  const out = [];
  if (fm.name !== name) out.push(`${name}: frontmatter name is "${fm.name ?? ''}", the folder is "${name}"`);
  for (const word of SAYS) if (!(fm.description ?? '').includes(word)) out.push(`${name}: the description does not say "${word}"`);
  return out;
};

const version = readFileSync(join(SKILLS, 'VERSION'), 'utf8').trim();
if (!/^\d+\.\d+\.\d+$/u.test(version)) findings.push(`skills/VERSION is not a version: ${version}`);

for (const dir of readdirSync(SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory())) {
  const file = join(SKILLS, dir.name, 'SKILL.md');
  if (!existsSync(file)) {
    findings.push(`${dir.name}: no SKILL.md`);
    continue;
  }
  const text = readFileSync(file, 'utf8');
  const fm = frontmatter(text);
  const lines = text.split('\n').length;
  findings.push(...frontmatterFindings(dir.name, fm));
  if (lines >= MAX_LINES) findings.push(`${dir.name}: ${String(lines)} lines, ${String(MAX_LINES)} is the cap`);
  if (text.includes('../')) findings.push(`${dir.name}: reaches for ../ — a skill is self-contained`);
}

if (!existsSync(join(SKILLS, 'INSTALL_FOR_AGENTS.md'))) findings.push('skills/INSTALL_FOR_AGENTS.md is missing');
if (HOSTS.length !== HOST_COUNT) findings.push(`${String(HOSTS.length)} plugin folders at the root, ${String(HOST_COUNT)} hosts expected: ${HOSTS.join(' ')}`);

for (const host of HOSTS) {
  const file = join(root, host, 'plugin.json');
  if (!existsSync(file)) {
    findings.push(`${host}/plugin.json is missing`);
    continue;
  }
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  if (manifest.version !== version) findings.push(`${host}/plugin.json says ${String(manifest.version)}, skills/VERSION says ${version}`);
  if (manifest.name !== 'briefy') findings.push(`${host}/plugin.json is not named briefy`);
  if (manifest.skills !== './skills') findings.push(`${host}/plugin.json does not point at ./skills`);
  // The MCP server rides in every plugin (plan step 2b): one server, the same line, in all three.
  const served = manifest.mcpServers?.briefy;
  if (served?.command !== 'briefy' || JSON.stringify(served.args) !== JSON.stringify(['mcp'])) findings.push(`${host}/plugin.json does not serve \`briefy mcp\``);
}

if (findings.length > 0) {
  console.error(findings.map((f) => `skills: ${f}`).join('\n'));
  process.exit(1);
}
console.log(`skills: ${String(readdirSync(SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory()).length)} skills, ${String(HOSTS.length)} manifests at ${version}`);
