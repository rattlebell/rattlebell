import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { beforeEach, describe, expect, it } from 'vitest';

import { saveManifest } from '../../lib/project.ts';
import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import { specLockedRelease } from '../../testing/compiler-release.ts';
import {
  createSpecCheckout,
  createSpecInstalledCheckout,
  createSpecMachine,
  createSpecProjectFolder,
  serveSpecLockedApp,
  specLockedAppManifest,
} from '../../testing/locked-project.ts';
import { createSpecProofSystem } from '../../testing/proof-system.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { proveCommand } from '../prove.ts';
import { loadProjectOverview } from './project-overview.ts';

const PROVE_INPUT = { options: { 'default-tactic': false }, positionals: [] };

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

  it.each([
    { title: 'without a pin', pin: null, code: 'toolchain-not-pinned' },
    {
      title: 'whose pin changed after the install',
      pin: compilerPinSchema.parse('rattle-foundation@0.1.0-preview.2'),
      code: 'toolchain-not-installed',
    },
  ])('answers the error bell prove ends with for an installed project $title', async ({ pin, code }) =>
  {
    const { folderPath, machine } = await createSpecInstalledCheckout();
    const context = machine.buildContext({ isOffline: false });

    getSpecValue(await saveManifest({ folderPath: folderPath, manifest: { ...specLockedAppManifest, rattle: pin } }));

    const proveError = getSpecError(await proveCommand.run(PROVE_INPUT, context));

    expect(proveError.code).toBe(code);
    expect(getSpecValue(await loadProjectOverview(context))).toMatchObject({
      install: { isInstalled: false, code: code, fix: proveError.fix },
      installMessage: proveError.message,
    });
  });

  it('answers the error bell prove ends with for a lockfile without a proof kit', async () =>
  {
    const { folderPath, machine } = await createSpecInstalledCheckout();
    const context = machine.buildContext({ isOffline: false });
    const lockfilePath = join(folderPath, LOCKFILE_FILE_NAME);
    const lockfileText = await readFile(lockfilePath, 'utf8');

    await writeFile(lockfilePath, lockfileText.replace(`"${specLockedRelease.proofKitIntegrity}"`, 'null'));

    const proveError = getSpecError(await proveCommand.run(PROVE_INPUT, context));

    expect(proveError.code).toBe('proof-kit-not-found');
    expect(getSpecValue(await loadProjectOverview(context))).toMatchObject({
      toolchain: { proofKit: 'none' },
      install: { isInstalled: false, code: 'proof-kit-not-found', fix: proveError.fix },
      installMessage: proveError.message,
    });
  });

  it('answers a project whose toolchain is not on the machine yet as ready, since the first proof loads it', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect(getSpecValue(await loadProjectOverview(machine.buildContext({ isOffline: false })))).toMatchObject({
      toolchain: { isInstalled: false, proofKit: 'not-installed' },
      install: { isInstalled: true },
      installMessage: null,
    });
  });

  it('answers a project that was installed and proved as ready, and asks the registry nothing', async () =>
  {
    const { machine } = await createSpecInstalledCheckout(createSpecProofSystem({
      proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: [] } }),
    }));
    const context = machine.buildContext({ isOffline: false });

    // The first run that needs the toolchain loads it, not the install.
    getSpecValue(await proveCommand.run(PROVE_INPUT, context));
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
