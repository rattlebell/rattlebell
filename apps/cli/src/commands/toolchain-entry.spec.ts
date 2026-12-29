import { describe, expect, it } from 'vitest';

import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { LoadToolchains } from '../resolve/toolchain-lock.ts';

import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';

import { getSpecError } from '../testing/bell-result.ts';
import { specListedMacBuild, specListedRelease, specLockedRelease } from '../testing/compiler-release.ts';
import { loadMacToolchainEntry, loadNewestMacPin } from './toolchain-entry.ts';

const buildSpecLoader = (toolchains: ListedToolchain[]): LoadToolchains =>
{
  return () => Promise.resolve({ success: true, value: toolchains });
};

describe('the fix of a command with --target where the registry lists no toolchain for a Mac', () =>
{
  it('names the newest release that has one where the pinned one has none', async () =>
  {
    const entry = await loadMacToolchainEntry({
      compiler: buildSpecFoundationCompiler('0.1.0-preview.2', 'a'.repeat(40)),
      lockfile: null,
      loadToolchains: buildSpecLoader([specListedRelease, specListedMacBuild]),
    });

    expect(getSpecError(entry)).toEqual({
      code: 'toolchain-not-found',
      message: 'The registry lists no toolchain of Rattle Foundation 0.1.0-preview.2 for macOS on Apple silicon.',
      fix:
        'Leave out --target to build for x86-64 Linux, which a Mac does in Docker. The newest release with one is rattle-foundation@0.1.0-preview.3: `bell toolchain install --target aarch64-darwin rattle-foundation@0.1.0-preview.3` pins it.',
    });
  });

  it('names Docker alone where no release has one', async () =>
  {
    const loadToolchains = buildSpecLoader([specListedRelease]);
    const fix = 'Leave out --target to build for x86-64 Linux, which a Mac does in Docker.';

    expect(getSpecError(await loadNewestMacPin(loadToolchains))).toEqual({
      code: 'toolchain-not-found',
      message: 'The registry lists no toolchain for macOS on Apple silicon.',
      fix: fix,
    });

    const entry = await loadMacToolchainEntry({
      compiler: specLockedRelease.compiler,
      lockfile: null,
      loadToolchains: loadToolchains,
    });

    expect(getSpecError(entry).fix).toBe(fix);
  });
});
