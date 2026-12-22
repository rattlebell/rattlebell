import { describe, expect, it } from 'vitest';

import { findUpdateCommand } from './update-command.ts';

describe('findUpdateCommand', () =>
{
  it.each([
    {
      bundleUrl: 'file:///opt/homebrew/Cellar/rattlebell/0.4.0/libexec/lib/node_modules/rattlebell/dist/bell.mjs',
      command: 'brew upgrade rattlebell',
    },
    {
      bundleUrl: 'file:///home/ada/.rattlebell/cli/rattlebell-0.4.0/dist/bell.mjs',
      command: 'curl -fsSL https://rattlebell.com/install | sh',
    },
    {
      bundleUrl:
        'file:///home/ada/.local/share/pnpm/global/v11/166cf-0/node_modules/.pnpm/rattlebell@0.4.0/node_modules/rattlebell/dist/bell.mjs',
      command: 'pnpm add --global rattlebell',
    },
    {
      bundleUrl: 'file:///home/ada/.bun/install/global/node_modules/rattlebell/dist/bell.mjs',
      command: 'bun add --global rattlebell',
    },
    {
      bundleUrl: 'file:///usr/local/lib/node_modules/rattlebell/dist/bell.mjs',
      command: 'npm install --global rattlebell',
    },
    { bundleUrl: 'file:///home/ada/rattlebell/apps/cli/dist/bell.mjs', command: 'npm install --global rattlebell' },
  ])('answers $command for $bundleUrl', (testCase) =>
  {
    expect(findUpdateCommand(testCase.bundleUrl)).toBe(testCase.command);
  });
});
