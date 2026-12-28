import { describe, expect, it } from 'vitest';

import { findUpdateCommand } from './update-command.ts';

describe('findUpdateCommand', () =>
{
  it.each([
    {
      bundleUrl: 'file:///opt/homebrew/Cellar/rattlebell/0.4.0/libexec/lib/node_modules/rattlebell/dist/bell.mjs',
      platform: 'darwin',
      command: 'brew upgrade rattlebell',
    },
    {
      bundleUrl: 'file:///home/ada/.rattlebell/cli/rattlebell-0.4.0/dist/bell.mjs',
      platform: 'linux',
      command: 'curl -fsSL https://rattlebell.com/install | sh',
    },
    {
      bundleUrl: 'file:///C:/Users/ada/.rattlebell/cli/rattlebell-0.4.0/dist/bell.mjs',
      platform: 'win32',
      command: 'irm https://rattlebell.com/install.ps1 | iex',
    },
    {
      bundleUrl:
        'file:///home/ada/.local/share/pnpm/global/v11/166cf-0/node_modules/.pnpm/rattlebell@0.4.0/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      command: 'pnpm add --global rattlebell',
    },
    {
      bundleUrl: 'file:///home/ada/.bun/install/global/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      command: 'bun add --global rattlebell',
    },
    {
      bundleUrl: 'file:///usr/local/lib/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      command: 'npm install --global rattlebell',
    },
    {
      bundleUrl: 'file:///C:/Users/ada/AppData/Roaming/npm/node_modules/rattlebell/dist/bell.mjs',
      platform: 'win32',
      command: 'npm install --global rattlebell',
    },
    {
      bundleUrl: 'file:///home/ada/rattlebell/apps/cli/dist/bell.mjs',
      platform: 'linux',
      command: 'npm install --global rattlebell',
    },
  ])('answers $command for $bundleUrl', (testCase) =>
  {
    expect(findUpdateCommand(testCase.bundleUrl, testCase.platform)).toBe(testCase.command);
  });
});
