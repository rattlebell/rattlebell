import { describe, expect, it } from 'vitest';

import { findBellInstall, standaloneInstall, unknownPackageInstall } from './bell-install.ts';

describe('findBellInstall', () =>
{
  it.each([
    {
      fileUrl: 'file:///opt/homebrew/Cellar/rattlebell/0.4.0/libexec/lib/node_modules/rattlebell/dist/bell.mjs',
      platform: 'darwin',
      description: 'installed with Homebrew',
      updateText: 'Update with: brew upgrade rattlebell',
    },
    {
      fileUrl: 'file:///home/ada/.rattlebell/cli/rattlebell-0.4.0/dist/bell.mjs',
      platform: 'linux',
      description: 'installed with the install script',
      updateText: 'Update with: curl -fsSL https://rattlebell.com/install | sh',
    },
    {
      fileUrl: 'file:///C:/Users/ada/.rattlebell/cli/rattlebell-0.4.0/dist/bell.mjs',
      platform: 'win32',
      description: 'installed with the install script',
      updateText: 'Update with: irm https://rattlebell.com/install.ps1 | iex',
    },
    {
      fileUrl:
        'file:///home/ada/.local/share/pnpm/global/5/.pnpm/rattlebell@0.4.0/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      description: 'installed with pnpm',
      updateText: 'Update with: pnpm add --global rattlebell',
    },
    {
      fileUrl:
        'file:///home/ada/.local/share/pnpm/store/v11/links/@/rattlebell/0.4.0/b45bf456b59a603e9aa8f4fe539ceec0ba5f102cc53d97cfb9bf863c089e7f70/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      description: 'installed with pnpm',
      updateText: 'Update with: pnpm add --global rattlebell',
    },
    {
      fileUrl:
        'file:///home/ada/.local/share/pnpm/global/v11/166cf-0/node_modules/.pnpm/rattlebell@0.4.0/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      description: 'installed with pnpm',
      updateText: 'Update with: pnpm add --global rattlebell',
    },
    {
      fileUrl: 'file:///home/ada/.bun/install/global/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      description: 'installed with bun',
      updateText: 'Update with: bun add --global rattlebell',
    },
    {
      fileUrl: 'file:///usr/local/lib/node_modules/rattlebell/dist/bell.mjs',
      platform: 'linux',
      description: 'installed with npm',
      updateText: 'Update with: npm install --global rattlebell',
    },
    {
      fileUrl: 'file:///C:/Users/ada/AppData/Roaming/npm/node_modules/rattlebell/dist/bell.mjs',
      platform: 'win32',
      description: 'installed with npm',
      updateText: 'Update with: npm install --global rattlebell',
    },
  ])('answers "$description" for $fileUrl', ({ fileUrl, platform, ...install }) =>
  {
    expect(findBellInstall({ fileUrl: fileUrl, platform: platform, otherwise: unknownPackageInstall }))
      .toEqual(install);
  });

  it.each([
    'file:///home/ada/rattlebell/apps/cli/dist/bell.mjs',
    'file:///home/ada/.config/yarn/global/node_modules/rattlebell/dist/bell.mjs',
  ])('names no install for the package at %s, and the command of npm', (fileUrl) =>
  {
    expect(findBellInstall({ fileUrl: fileUrl, platform: 'linux', otherwise: unknownPackageInstall })).toEqual({
      description: null,
      updateText: 'Update with: npm install --global rattlebell',
    });
  });

  it('names a binary in a place of its own as standalone, with the page of the latest release', () =>
  {
    const install = findBellInstall({
      fileUrl: 'file:///home/ada/bin/bell',
      platform: 'linux',
      otherwise: standaloneInstall,
    });

    expect(install).toEqual({
      description: 'standalone binary',
      updateText: 'Download it from https://github.com/rattlebell/rattlebell/releases/latest',
    });
  });
});
