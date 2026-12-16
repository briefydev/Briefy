// E79's original repo fixture (M17 E6), retained for harness/brief.test.ts after runner retirement.
export const FILES: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: 'e79', type: 'module', scripts: { test: 'node -e ""' } }),
  'README.md': '# e79\nA service with a couple of routes.\n',
  'src/routes.js': 'export const routes = [];\n',
};
