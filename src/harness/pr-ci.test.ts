// A workflow read as one that checks a pull request, or not.
import { describe, expect, it } from 'vitest';
import { runsOnPr } from './pr-ci.js';

describe('a workflow that checks pull requests', () => {
  it.each([
    ['on: push\njobs: {}\n'],
    ['on: [push, pull_request]\n'],
    ['"on":\n  pull_request:\n    paths: [src/**]\n'],
    ['on:\n- pull_request\n- workflow_dispatch\n'],
    ['on:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\n'],
    ['on:\n  pull_request:\n    types: [opened]\n    branches:\n      - release\n      - main\njobs: {}\n'],
    ['on:\n  push:\n    branches: ["**"]\n'],
    ['on: [push]\njobs:\n  image:\n    steps:\n      - with:\n          tags: latest\n'],
    ['on: { push: { branches: [main] } }\n'],
    ['on:\n  pull_request:\n    branches: [\n      main,\n    ]\n'],
    ['on:\n  pull_request:\n    branches:\n      [main]\n'],
    ['on:\n  pull_request:\n    branches: ["ma??"]\n'],
    ['on:\n  push:\n    branches: [\n      "**"\n    ]\n'],
    ['on:\n  push:\n    tags: ["v*"]\n    branches-ignore: [old]\n'],
  ])('is one: %j', (text) => { expect(runsOnPr(text, 'main')).toBe(true); });

  it.each([
    ['on:\n  push:\n    branches: [main]\njobs: {}\n'],
    ['on:\n  push:\n    tags: ["v*"]\n'],
    ['on:\n  pull_request_target:\n    types: [labeled]\n'],
    ['on:\n  schedule:\n    - cron: "0 3 * * *"\njobs:\n  a:\n    steps:\n      - run: git push\n'],
    ['on: workflow_dispatch\n# on: pull_request\n'],
    ['on:\n  push:\n    branches: [main] # production\n'],
    ['on:\n  push:\n    branches:\n      - main # prod\n'],
    ['on:\n  pull_request:\n    branches: [release] # x\n'],
    ['on:\n  pull_request:\n    branches: [release]\n'],
    ['on:\n  pull_request:\n    branches: [main-next]\n'],
    ['name: none\n'],
  ])('is none: %j', (text) => { expect(runsOnPr(text, 'main')).toBe(false); });
});
