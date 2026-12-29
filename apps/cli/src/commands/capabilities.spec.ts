import { describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import type { CommandContext } from '../command.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';
import { buildSpecCrateFunction } from '@rattlebell/proof-system/crate-function.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  buildSpecCrateAnswer,
  buildSpecLoadedCrateFunctions,
  createSpecProofSystem,
  setUpSpecCompilerProject,
  specAcceptedAnswer,
} from '../testing/proof-system.ts';
import { capabilitiesCommand } from './capabilities.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

const INPUT = { options: {}, positionals: [] };

const sourcesDigest = computeIntegrity(Buffer.from('the sources of app'));

const machineError: BellError = { code: 'docker-run-failed', message: 'Docker refused.', fix: 'Start Docker.' };
const documentError: BellError = {
  code: 'registry-unreachable',
  message: 'The registry did not answer.',
  fix: 'Try again later.',
};

const geometryDocument = buildSpecPackageDocumentFromVersions({
  name: 'geometry',
  versions: [buildSpecPackageVersion({ name: 'geometry', version: '1.0.0' })],
});

const measuringFunction = buildSpecCrateFunction('geometry::measure', { isForeignCode: true });

const setUpProject = async (params: {
  proofSystem?: SpecProofSystem;
  document?: BellResult<PackageDocument>;
} = {}): Promise<{ context: CommandContext; project: SpecCompilerProject; }> =>
{
  const project = await setUpSpecCompilerProject({
    proofSystem: params.proofSystem ?? createSpecProofSystem({
      loadCrateFunctions: () =>
      {
        return Promise.resolve({
          success: true,
          value: buildSpecLoadedCrateFunctions([measuringFunction], sourcesDigest),
        });
      },
    }),
  });
  const document = params.document ?? { success: true, value: geometryDocument };

  return {
    context: {
      ...project.context,
      registry: {
        ...project.context.registry,
        packages: { ...project.context.registry.packages, getPackageDocument: () => Promise.resolve(document) },
      },
    },
    project: project,
  };
};

const absentIo = [{ capability: 'any-io', state: 'absent' }, { capability: 'contract-io', state: 'absent' }];
const listUnknownIo = (reason: string): unknown[] =>
{
  return [
    { capability: 'any-io', state: 'unknown', reason: reason },
    { capability: 'contract-io', state: 'unknown', reason: reason },
  ];
};

describe('capabilitiesCommand', () =>
{
  it('lists the project and each package with what it may do, and leaves the project unproved', async () =>
  {
    const { context, project } = await setUpProject();

    const listed = getSpecValue(await capabilitiesCommand.run(INPUT, context));

    expect(listed).toEqual({
      projectName: 'app',
      packages: [
        {
          name: 'app',
          version: '1.0.0',
          source: 'project',
          own: [...listUnknownIo('not-proved'), { capability: 'foreign-code', state: 'absent' }],
          throughDependencies: [
            { capability: 'any-io', state: 'unknown', packages: ['geometry'] },
            { capability: 'contract-io', state: 'unknown', packages: ['geometry'] },
            { capability: 'foreign-code', state: 'present', packages: ['geometry'] },
          ],
        },
        {
          name: 'geometry',
          version: '1.0.0',
          source: 'registry',
          own: [
            ...listUnknownIo('foreign-code'),
            {
              capability: 'foreign-code',
              state: 'present',
              functions: [{ path: 'geometry::measure', place: { path: 'src/lib.rt', line: 1, column: 1 } }],
            },
          ],
          throughDependencies: [...absentIo, { capability: 'foreign-code', state: 'absent' }],
        },
      ],
      unread: [],
      unchecked: [],
    });
    expect(drawSpecResult(capabilitiesCommand, listed).plain).toContain(
      'geometry 1.0.0 → foreign code → geometry::measure in src/lib.rt:1:1\n',
    );
    expect(project.reportedEvents).toEqual([
      { kind: 'activity', label: 'Reading what the packages may do', progress: null },
      { kind: 'activity', label: 'Checking the locked versions', progress: null },
    ]);
  });

  it.each([
    { title: 'these very sources', digest: sourcesDigest, own: absentIo },
    {
      title: 'other sources',
      digest: computeIntegrity(Buffer.from('the sources of app before an edit')),
      own: listUnknownIo('not-proved'),
    },
  ])('counts the proof of an earlier command where it is of $title', async (testCase) =>
  {
    const { context, project } = await setUpProject({
      proofSystem: createSpecProofSystem({
        loadCrateFunctions: () =>
        {
          return Promise.resolve({ success: true, value: buildSpecLoadedCrateFunctions([], sourcesDigest) });
        },
      }),
    });
    getSpecValue(
      await context.store.saveKnownProof(project.projectFolderPath, {
        proofInputDigest: testCase.digest,
        provedBy: 'bell prove',
        packages: [buildSpecCrateAnswer('app', specAcceptedAnswer)],
      }),
    );

    const listed = getSpecValue(await capabilitiesCommand.run(INPUT, context));

    expect(listed.packages[0]?.own.slice(0, 2)).toEqual(testCase.own);
    // The registry accepted it.
    expect(listed.packages[1]?.own.slice(0, 2)).toEqual(absentIo);
  });

  it('names a package whose document did not load, and knows nothing of its IO then', async () =>
  {
    const { context } = await setUpProject({
      proofSystem: createSpecProofSystem({
        loadCrateFunctions: () => Promise.resolve({ success: true, value: buildSpecLoadedCrateFunctions([]) }),
      }),
      document: { success: false, error: documentError },
    });

    const listed = getSpecValue(await capabilitiesCommand.run(INPUT, context));

    expect(listed.unchecked).toEqual([{ name: 'geometry', error: documentError }]);
    expect(listed.packages[1]?.own.slice(0, 2)).toEqual(listUnknownIo('not-proved'));
  });

  it('succeeds with every package unread where the compiler does not answer', async () =>
  {
    const { context } = await setUpProject({
      proofSystem: createSpecProofSystem({
        loadCrateFunctions: () => Promise.resolve({ success: false, error: machineError }),
      }),
    });

    const listed = getSpecValue(await capabilitiesCommand.run(INPUT, context));

    expect(listed.unread).toEqual([
      { name: 'app', error: machineError },
      { name: 'geometry', error: machineError },
    ]);
    expect(capabilitiesCommand.exitStatus).toBeUndefined();
  });

  it('fails where an interrupt ended the reading', async () =>
  {
    const { context, project } = await setUpProject({
      proofSystem: createSpecProofSystem({
        loadCrateFunctions: () =>
        {
          process.emit('SIGINT');

          return Promise.resolve({ success: false, error: machineError });
        },
      }),
    });

    expect(getSpecError(await capabilitiesCommand.run(INPUT, context))).toEqual({
      code: 'build-failed',
      message: 'The reading of what the packages may do was interrupted.',
      fix: 'Run `bell capabilities` again.',
    });
    expect(project.reportedEvents).toHaveLength(1);
  });

  it('ends with the error of the machine that runs no compiler', async () =>
  {
    const { context } = await setUpProject();

    const failed = await capabilitiesCommand.run(INPUT, {
      ...context,
      host: { ...context.host, platform: 'win32', arch: 'arm64' },
    });

    expect(getSpecError(failed).code).toBe('host-unsupported');
  });
});
