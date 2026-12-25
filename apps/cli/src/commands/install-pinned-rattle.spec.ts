import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Manifest } from '@rattlebell/contract/manifest';

import type { InstallResult } from './install.ts';

import {
  buildLockedRegistryPackage,
  buildSpecCommandContext,
  buildSpecLockfile,
  buildSpecManifest,
  buildSpecPinnedManifest,
  publishSpecPackage,
  resetSpecWorld,
  specWorld,
} from '../testing/dependency-commands.ts';
import { specAcceptedElsewhere } from '../testing/index-versions.ts';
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

const runInstall = (frozenLockfile: boolean | null): Promise<BellResult<InstallResult>> =>
{
  return installCommand.run(
    { options: { 'frozen-lockfile': frozenLockfile }, positionals: [] },
    buildSpecCommandContext(),
  );
};

const lockedNewerJson = buildSpecLockfile({ json: buildLockedRegistryPackage('json', '1.5.0') });

describe('installCommand with a pinned Rattle', () =>
{
  beforeEach(() =>
  {
    resetSpecWorld();
    publishSpecPackage('json', ['1.0.0', '1.4.0', '1.5.0'], { platforms: { '1.5.0': specAcceptedElsewhere } });
  });

  it.each<{ title: string; manifest: Manifest; isLocked: boolean; version: string; line: string; }>([
    {
      title: 'takes the older version proved with the pinned Rattle and says why it passed over the newer one',
      manifest: buildSpecPinnedManifest({ json: '^1.0.0' }),
      isLocked: false,
      version: '1.4.0',
      line: 'Took json 1.4.0; passed over 1.5.0 (proved with Rattle fedcba9, this project uses Rattle 0123456).',
    },
    {
      title: 'moves a locked version that still fits its range once the pin is a Rattle that did not prove it',
      manifest: buildSpecPinnedManifest({ json: '^1.0.0' }),
      isLocked: true,
      version: '1.4.0',
      line: 'Took json 1.4.0; passed over 1.5.0 (proved with Rattle fedcba9, this project uses Rattle 0123456).',
    },
    {
      title: 'keeps a waived locked version proved with another Rattle and says so',
      manifest: buildSpecPinnedManifest({}, { unsafeDependencies: { json: '^1.0.0' } }),
      isLocked: true,
      version: '1.5.0',
      line: 'json 1.5.0 stands in unsafeDependencies, proved with Rattle fedcba9, this project uses Rattle 0123456.',
    },
    {
      title: 'takes without a pin the newest version whichever Rattle proved it, and passes over none',
      manifest: buildSpecManifest({ json: '^1.0.0' }),
      isLocked: false,
      version: '1.5.0',
      line: 'Wrote rattlebell.lock.',
    },
  ])('$title', async (example) =>
  {
    specWorld.manifest = example.manifest;
    specWorld.lockfile = example.isLocked ? lockedNewerJson : null;

    const installed = await runInstall(null);

    expect(installed).toMatchObject({ success: true, value: { packages: { json: { version: example.version } } } });
    expect(specWorld.lockfile).toEqual(
      buildSpecLockfile({ json: buildLockedRegistryPackage('json', example.version) }),
    );
    expect(installed.success ? installCommand.text(installed.value).split('\n').at(-1) : null).toBe(example.line);
  });

  it('fails a frozen install on a locked version proved with another Rattle, naming the install that moves it, before any write', async () =>
  {
    specWorld.manifest = buildSpecPinnedManifest({ json: '^1.0.0' });
    specWorld.lockfile = lockedNewerJson;

    const installed = await runInstall(true);

    expect(installed).toEqual({
      success: false,
      error: {
        code: 'version-not-accepted',
        message:
          'rattlebell.lock locks versions that are held back: json 1.5.0 (proved with Rattle fedcba9, this project uses Rattle 0123456). A frozen install resolves nothing, so it cannot move them.',
        fix:
          'Run `bell install --no-frozen-lockfile`, which moves json to the newest version of its range the platform accepted for this project or names the command that adds it to unsafeDependencies, and commit rattlebell.lock.',
      },
    });
    expect(specWorld.writes).toEqual([]);
  });
});
