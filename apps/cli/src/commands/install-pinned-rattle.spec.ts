import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { InstallCommandResult } from './install.ts';

import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specListedRelease, specLockedRelease } from '../testing/compiler-release.ts';
import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedLockfile,
  buildSpecPinnedManifest,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { specAcceptedElsewhere, specOtherCompiler } from '../testing/index-versions.ts';
import { installCommand } from './install.ts';

// The real resolver runs here, which install.spec.ts replaces.
vi.mock('../lib/project.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeProjectModule;
});
vi.mock('../lib/lockfile.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeLockfileModule;
});
vi.mock('../lib/links.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeLinksModule;
});
vi.mock('../lib/rattle-manifest-file.ts', async () =>
{
  const kit = await import('../testing/dependency-commands.ts');

  return kit.fakeRattleManifestFileModule;
});

const runInstall = (
  frozenLockfile: boolean | null,
  env: Record<string, string> = {},
): Promise<BellResult<InstallCommandResult>> =>
{
  return installCommand.run(
    { options: { 'frozen-lockfile': frozenLockfile }, positionals: [] },
    buildSpecCommandContext(env),
  );
};

const otherListedRelease = buildSpecImportedToolchain({
  compiler: specOtherCompiler,
  importedAt: '2026-12-22T10:00:00.000Z',
  proofKit: null,
});

const newerJsonPackages = { json: buildLockedRegistryPackage('json', '1.5.0') };

describe('installCommand with a pinned compiler', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('json', ['1.0.0', '1.4.0', '1.5.0'], { platforms: { '1.5.0': specAcceptedElsewhere } });
  });

  it.each<{ title: string; manifest: ProjectManifest; isLocked: boolean; version: string; line: string; }>([
    {
      title: 'takes the older version proved with the pinned compiler and says why it passed over the newer one',
      manifest: buildSpecPinnedManifest({ json: '^1.0.0' }),
      isLocked: false,
      version: '1.4.0',
      line:
        'Took json 1.4.0; passed over 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3).',
    },
    {
      title: 'moves a locked version that still fits its range once the pin is a compiler that did not prove it',
      manifest: buildSpecPinnedManifest({ json: '^1.0.0' }),
      isLocked: true,
      version: '1.4.0',
      line:
        'Took json 1.4.0; passed over 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3).',
    },
    {
      title: 'keeps a waived locked version proved with another compiler and says so',
      manifest: buildSpecPinnedManifest({}, { unsafeDependencies: { json: '^1.0.0' } }),
      isLocked: true,
      version: '1.5.0',
      line:
        'json 1.5.0 stands in unsafeDependencies: proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3.',
    },
    {
      title: 'takes without a pin the newest version whichever compiler proved it, and passes over none',
      manifest: buildSpecManifest({ json: '^1.0.0' }),
      isLocked: false,
      version: '1.5.0',
      line: 'Wrote rattlebell.lock.',
    },
  ])('$title', async (example) =>
  {
    const buildLockfile = example.manifest.rattle === null ? buildSpecLockfile : buildSpecPinnedLockfile;

    specWorld.manifest = example.manifest;
    specWorld.lockfile = example.isLocked ? buildSpecLockfile(newerJsonPackages) : null;

    const installed = getSpecValue(await runInstall(null));

    expect(installed).toMatchObject({ packages: { json: { version: example.version } } });
    expect(specWorld.lockfile).toEqual(buildLockfile({ json: buildLockedRegistryPackage('json', example.version) }));
    expect(installCommand.text(installed).split('\n').at(-1)).toBe(example.line);
  });

  it('fails a frozen install on a locked version proved with another compiler, naming the install that moves it, before any write', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecPinnedLockfile(newerJsonPackages);

    const installed = await runInstall(true);

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.5.0 (proved with Rattle Foundation 0.1.0-preview.2, this project uses Rattle Foundation 0.1.0-preview.3). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
    expect(specWorld.writes).toEqual([]);
  });

  it('fails a frozen install whose lockfile holds no toolchain of the pin, and reads no list', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') });

    expect(getSpecError(await runInstall(true)).code).toBe('lockfile-frozen');
    expect(specWorld.toolchainListReadCount).toBe(0);
    expect(specWorld.writes).toEqual([]);
  });

  it('replaces the toolchain entry of another release than the pin', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = {
      ...buildSpecLockfile(newerJsonPackages),
      toolchain: { ...specLockedRelease, compiler: specOtherCompiler },
    };

    getSpecValue(await runInstall(null));

    expect(specWorld.lockfile).toEqual(
      buildSpecPinnedLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }),
    );
    expect(specWorld.toolchainListReadCount).toBe(1);
  });

  it('answers toolchain-not-found for a pin the registry does not list, before it resolves or writes', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.toolchains = [otherListedRelease];

    expect(getSpecError(await runInstall(null)).code).toBe('toolchain-not-found');
    expect(specWorld.indexReads).toEqual([]);
    expect(specWorld.writes).toEqual([]);
  });
});

const OLD_PIN = '0123456789abcdef0123456789abcdef01234567';

describe('installCommand on a project from before bell 0.9.0', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('json', ['1.0.0', '1.4.0']);
    specWorld.manifest = buildSpecManifest({ json: '^1.0.0' });
    specWorld.toolchains = [specListedRelease, otherListedRelease];
  });

  it.each([{ env: {} }, { env: { CI: 'true' } }])(
    'pins the newest toolchain, writes the lockfile anew, and names both with --no-frozen-lockfile and $env',
    async ({ env }) =>
    {
      specWorld.oldPin = OLD_PIN;
      specWorld.hasOldLockfile = true;

      const installed = getSpecValue(await runInstall(false, env));

      expect(specWorld.manifest).toEqual(buildSpecPinnedManifest({ json: '^1.0.0' }));
      expect(specWorld.lockfile).toEqual(
        buildSpecPinnedLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }),
      );
      expect(specWorld.toolchainListReadCount).toBe(1);
      expect(installed.move).toEqual({
        pin: { oldPin: OLD_PIN, newPin: 'rattle-foundation@0.1.0-preview.3' },
        hasReplacedLockfile: true,
      });
      expect(installCommand.text(installed).split('\n').slice(0, 2)).toEqual([
        `Moved the pin in rattlebell.json from the commit ${OLD_PIN} to rattle-foundation@0.1.0-preview.3, the newest release the registry lists.`,
        'Resolved every dependency anew, because rattlebell.lock had the format bell wrote before version 0.9.0.',
      ]);
    },
  );

  it('replaces an old lockfile alone, and leaves a manifest without a pin as it is', async () =>
  {
    specWorld.hasOldLockfile = true;

    const installed = getSpecValue(await runInstall(false));

    expect(installed.move).toEqual({ pin: null, hasReplacedLockfile: true });
    expect(specWorld.savedManifests).toEqual([]);
    expect(specWorld.lockfile).toEqual(buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.4.0') }));
  });

  it('changes nothing when the registry lists no toolchain to pin', async () =>
  {
    specWorld.oldPin = OLD_PIN;
    specWorld.hasOldLockfile = true;
    specWorld.toolchains = [];

    expect(getSpecError(await runInstall(false)).code).toBe('toolchain-not-found');
    expect(specWorld.writes).toEqual([]);
  });

  it.each<{ title: string; frozenLockfile: boolean | null; oldPin: string | null; code: string; }>([
    { title: 'an old pin without the flag', frozenLockfile: null, oldPin: OLD_PIN, code: 'invalid-manifest' },
    { title: 'an old pin with --frozen-lockfile', frozenLockfile: true, oldPin: OLD_PIN, code: 'invalid-manifest' },
    { title: 'an old lockfile without the flag', frozenLockfile: null, oldPin: null, code: 'invalid-lockfile' },
  ])('answers the error that names the command for $title, and writes nothing', async (example) =>
  {
    specWorld.oldPin = example.oldPin;
    specWorld.hasOldLockfile = true;

    const error = getSpecError(await runInstall(example.frozenLockfile));

    expect(error.code).toBe(example.code);
    expect(error.fix).toContain('bell install --no-frozen-lockfile');
    expect(specWorld.writes).toEqual([]);
  });
});
