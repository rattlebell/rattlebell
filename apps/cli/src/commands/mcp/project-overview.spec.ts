import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { beforeEach, describe, expect, it } from 'vitest';

import { saveManifest } from '../../lib/project.ts';
import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import {
  createSpecCheckout,
  createSpecMachine,
  createSpecProjectFolder,
  serveSpecLockedApp,
  specLockedAppManifest,
} from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { createSpecInstalledCheckout } from '../../testing/tool-answers.ts';
import { proveCommand } from '../prove.ts';
import { loadProjectOverview } from './project-overview.ts';

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('loadProjectOverview', () =>
{
  it('answers a project before its first install', async () =>
  {
    const folderPath = await createSpecProjectFolder(specLockedAppManifest);
    const machine = await createSpecMachine({ cwd: folderPath });

    expect(getSpecValue(await loadProjectOverview(machine.buildContext({ isOffline: false })))).toMatchObject({
      manifest: specLockedAppManifest,
      toolchain: { pin: specLockedAppManifest.rattle, compiler: null, isInstalled: false, proofKit: 'none' },
      install: { isInstalled: false, code: 'not-installed' },
      packages: [],
    });
  });

  it('answers the packages of a checkout nothing was installed in', async () =>
  {
    serveSpecLockedApp();

    const { machine } = await createSpecCheckout();

    expect(getSpecValue(await loadProjectOverview(machine.buildContext({ isOffline: false })))).toMatchObject({
      toolchain: { compiler: { distribution: 'rattle-foundation' }, isInstalled: false, proofKit: 'not-installed' },
      install: { isInstalled: false },
      packages: [{ name: 'geometry', locked: { version: '1.0.0' } }, { name: 'shapes' }],
    });
  });

  it('answers a manifest ahead of its lockfile, with the package the lockfile lacks', async () =>
  {
    const { folderPath, machine } = await createSpecInstalledCheckout();
    const manifest = projectManifestSchema.parse({
      ...specLockedAppManifest,
      dependencies: { ...specLockedAppManifest.dependencies, circles: '^1.0.0' },
    });

    getSpecValue(await saveManifest({ folderPath: folderPath, manifest: manifest }));

    expect(getSpecValue(await loadProjectOverview(machine.buildContext({ isOffline: false })))).toMatchObject({
      install: { isInstalled: false, code: 'not-installed' },
      installMessage: expect.stringContaining('circles') as unknown,
      packages: expect.arrayContaining([{ name: 'circles', locked: null, list: 'dependencies' }]) as unknown,
    });
  });

  it('answers a project that was installed and proved as ready, and asks the registry nothing', async () =>
  {
    const { machine } = await createSpecInstalledCheckout(createSpecProofSystem({
      proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: [] } }),
    }));
    const context = machine.buildContext({ isOffline: false });

    // The first run that needs the toolchain loads it, not the install.
    getSpecValue(await proveCommand.run({ options: { 'default-tactic': false }, positionals: [] }, context));
    fakeRegistry.requests.splice(0);

    expect(getSpecValue(await loadProjectOverview(context))).toMatchObject({
      toolchain: { isInstalled: true, proofKit: 'installed' },
      install: { isInstalled: true },
      installMessage: null,
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('ends with the error of every project command outside a project', async () =>
  {
    const machine = await createSpecMachine({ cwd: await createTemporaryFolder() });

    expect(getSpecError(await loadProjectOverview(machine.buildContext({ isOffline: false }))).code)
      .toBe('manifest-not-found');
  });
});
