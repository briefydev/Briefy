// What the extension needs before it can do anything, for someone who has it and not Briefy: what Briefy is, where it is,
// and the three lines to type. The panel and the options page show the same.
import { copies, made } from './page.js';

export const NEEDS_BRIEFY = 'Briefy is a free, open source program that runs coding agents on your computer. This extension lets it use your browser, and does nothing without it.';
const STEPS = [
  ['Install Briefy. Paste this in a terminal:', 'curl -fsSL https://briefy.sh/install.sh | sh'],
  ['Go to a project folder in the terminal and start it:', 'briefy'],
  ['Link this browser. Type this in Briefy:', '/browser pair'],
] as const;

export const drawSteps = (into: HTMLElement): void => {
  const list = made('ol', 'get');
  for (const [text, command] of STEPS) {
    const step = made('li'), box = made('div', 'command'), code = made('code', '', command), copy = made('button', '', 'Copy');
    copy.type = 'button';
    copy.ariaLabel = `Copy ${command}`;
    copies(copy, code);
    box.append(code, copy);
    step.append(made('p', '', text), box);
    list.append(step);
  }
  const more = made('p', 'quiet', 'For macOS and Linux. On Windows, run Briefy and your browser in WSL2. More at '), site = made('a', '', 'briefy.sh');
  site.href = 'https://briefy.sh';
  site.target = '_blank';
  site.rel = 'noreferrer';
  more.append(site, '.');
  into.replaceChildren(list, more);
};
