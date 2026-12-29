import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ContractsOutcome } from '@rattlebell/proof-system/proof-system';

import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { buildSpecContractsDocument, specLoadedContracts } from '../testing/contracts.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppManifest,
  specPulledAppLockfile,
} from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { loadInstalledContracts } from './installed-contracts.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

// app depends on @acme/http of the registry and on the folder shapes below it, and both need numbers.
const setUpApp = (proofSystem: SpecProofSystem): Promise<SpecCompilerProject> =>
{
  return setUpSpecCompilerProject({
    proofSystem: proofSystem,
    projectManifest: buildSpecCrateManifest({
      name: 'app',
      version: '0.3.0',
      root: 'src/main.rt',
      dependencies: { acme__http: '^1.0.0', shapes: { path: './shapes' } },
      rattle: specAppManifest.rattle ?? null,
    }),
    lockfile: buildSpecAppLockfile({
      acme__http: buildSpecRegistryEntry(['numbers'], '1.2.0'),
      numbers: buildSpecRegistryEntry([]),
      shapes: { source: 'path', path: 'shapes', dependencies: ['numbers'] },
    }),
    crateManifests: {
      acme__http: buildSpecCrateManifest({
        name: 'acme__http',
        version: '1.2.0',
        dependencies: { numbers: '^1.0.0' },
      }),
      numbers: buildSpecCrateManifest({ name: 'numbers' }),
      shapes: buildSpecCrateManifest({ name: 'shapes', version: '0.1.0', dependencies: { numbers: '^1.0.0' } }),
    },
  });
};

const createAnsweringProofSystem = (outcome: ContractsOutcome = specLoadedContracts): SpecProofSystem =>
{
  return createSpecProofSystem({ loadContracts: () => Promise.resolve({ success: true, value: outcome }) });
};

const load = (project: SpecCompilerProject, name: string | null): Promise<BellResult<LoadedContracts>> =>
{
  return loadInstalledContracts({
    context: project.context,
    commandText: 'bell docs',
    name: name === null ? null : packageNameSchema.parse(name),
  });
};

describe('loadInstalledContracts', () =>
{
  it.each([
    {
      title: 'the project itself',
      name: null,
      crate: 'app',
      version: '0.3.0',
      below: ['numbers', 'acme__http', 'shapes'],
    },
    {
      title: 'the project by its own name',
      name: 'app',
      crate: 'app',
      version: '0.3.0',
      below: ['numbers', 'acme__http', 'shapes'],
    },
    {
      title: 'a package of the registry',
      name: 'acme__http',
      crate: 'acme__http',
      version: '1.2.0',
      below: ['numbers'],
    },
    { title: 'a path dependency', name: 'shapes', crate: 'shapes', version: '0.1.0', below: ['numbers'] },
    { title: 'a package below a dependency', name: 'numbers', crate: 'numbers', version: '1.0.0', below: [] },
  ])('reads $title with the pinned toolchain, in a folder the store keeps for it', async (testCase) =>
  {
    const proofSystem = createAnsweringProofSystem();
    const project = await setUpApp(proofSystem);

    expect(getSpecValue(await load(project, testCase.name))).toEqual({
      origin: 'built',
      document: buildSpecContractsDocument({ name: testCase.crate, version: testCase.version }),
    });

    const [run] = proofSystem.contractsRuns;

    expect(run?.project.crates.map((crate) => crate.name)).toEqual([...testCase.below, testCase.crate]);
    expect(run?.project.crates.at(-1)?.folderPath).toBe(
      testCase.crate === 'app'
        ? project.projectFolderPath
        : buildCrateLinkFolderPath(project.projectFolderPath, packageNameSchema.parse(testCase.crate)),
    );
    expect(run?.toolchain.compiler).toEqual(specLockedRelease.compiler);
    expect(run?.workFolderPath).toMatch(new RegExp(`/\\.work/[0-9a-f]{64}/docs/${testCase.crate}$`, 'u'));
  });

  it('asks for no proof kit, and hands over no program', async () =>
  {
    const proofSystem = createAnsweringProofSystem();
    const project = await setUpApp(proofSystem);

    getSpecValue(await load(project, null));

    expect(proofSystem.contractsRuns).toMatchObject([{
      toolchain: { integrities: { proofKitIntegrity: null } },
      project: { programs: { found: [], faults: [] } },
    }]);
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading the contracts of app', progress: null },
    ]);
  });

  it.each([
    {
      title: 'the project',
      name: null,
      message: 'The compiler rejects the sources of the project:\n  numbers: expected `;`',
      fix:
        'Fix each error at the place it names, or, in an installed package, install another version of it, then run `bell docs` again.',
    },
    {
      title: 'a crate below it',
      name: 'acme__http',
      message: 'The compiler rejects the source of @acme/http 1.2.0 or of a package below it:\n  numbers: expected `;`',
      fix:
        'Install another version of the package each error names, or, where that one is a path dependency, fix the error at its place, then run `bell docs` again.',
    },
  ])('says what a person can do about rejected sources of $title', async (testCase) =>
  {
    const project = await setUpApp(createAnsweringProofSystem({
      kind: 'sources-rejected',
      errors: [{ crateName: packageNameSchema.parse('numbers'), message: 'expected `;`', place: null }],
    }));

    expect(getSpecError(await load(project, testCase.name))).toEqual({
      code: 'build-failed',
      message: testCase.message,
      fix: testCase.fix,
    });
  });

  it('holds off a second run for the same crate, and lets one for another crate go on', async () =>
  {
    const outcomesMeanwhile: BellResult<LoadedContracts>[] = [];
    const proofSystem: SpecProofSystem = createSpecProofSystem({
      loadContracts: async () =>
      {
        if (proofSystem.contractsRuns.length === 1)
        {
          outcomesMeanwhile.push(await load(project, 'acme__http'));
          outcomesMeanwhile.push(await load(project, null));
        }

        return { success: true, value: specLoadedContracts };
      },
    });
    const project = await setUpApp(proofSystem);

    getSpecValue(await load(project, 'acme__http'));

    expect(outcomesMeanwhile).toMatchObject([
      {
        success: false,
        error: {
          code: 'project-busy',
          message: `Another \`bell docs @acme/http\` works on this project, the process ${process.pid}.`,
        },
      },
      { success: true },
    ]);
  });

  it('sends the user of a stale install to a new one', async () =>
  {
    const project = await setUpSpecCompilerProject({
      proofSystem: createAnsweringProofSystem(),
      installedLockfile: specPulledAppLockfile,
    });

    expect(getSpecError(await load(project, 'geometry')).code).toBe('not-installed');
  });
});
