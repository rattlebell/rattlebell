import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ContractsOutcome } from '@rattlebell/proof-system/proof-system';

import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { SpecProofSystem } from '../testing/proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { buildSpecContractsDocument, specLoadedContracts } from '../testing/contracts.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { createSpecProofSystem } from '../testing/proof-system.ts';
import { buildContracts } from './contracts-build.ts';

const buildShapesProject = (): Parameters<typeof buildContracts>[0]['run']['project'] =>
{
  const built = buildProofProject({
    rootName: packageNameSchema.parse('acme__shapes'),
    packages: [
      { manifest: buildSpecCrateManifest({ name: 'numbers' }), folderPath: '/numbers' },
      {
        manifest: buildSpecCrateManifest({
          name: 'acme__shapes',
          version: '1.2.0',
          dependencies: { numbers: '^1.0.0' },
        }),
        folderPath: '/shapes',
      },
    ],
    programs: noPackagePrograms,
  });

  if (built.kind !== 'built')
  {
    throw new Error(`The project of the spec has the fault ${built.kind}.`);
  }

  return built.project;
};

const buildShapes = async (
  answer: BellResult<ContractsOutcome>,
): Promise<{ outcome: BellResult<LoadedContracts>; proofSystem: SpecProofSystem; }> =>
{
  const proofSystem = createSpecProofSystem({ loadContracts: () => Promise.resolve(answer) });
  const { compiler, ...integrities } = specLockedRelease;
  const outcome = await buildContracts({
    proofSystem: proofSystem.buildProofSystem({
      route: { kind: 'native', pythonPath: '/usr/bin/python3' },
      commandText: 'bell docs',
    }),
    run: {
      project: buildShapesProject(),
      toolchain: { compiler: compiler, integrities: integrities, folderPath: '/toolchain' },
      reportLine: () => null,
    },
    workFolderPath: '/work',
    sourcesTexts: { sourcesText: 'the source of @acme/shapes 1.2.0', rejectedFix: 'Take another version.' },
  });

  return { outcome: outcome, proofSystem: proofSystem };
};

describe('buildContracts', () =>
{
  it('answers the document of the root, in the form of a served one, from a run without a bound', async () =>
  {
    const { outcome, proofSystem } = await buildShapes({ success: true, value: specLoadedContracts });

    expect(getSpecValue(outcome)).toEqual({
      origin: 'built',
      document: buildSpecContractsDocument({ name: 'acme__shapes', version: '1.2.0' }),
    });
    expect(getSpecValue(outcome).document.functions.map((entry) => entry.findings)).toEqual([[]]);
    expect(proofSystem.contractsRuns).toMatchObject([{ workFolderPath: '/work', timeoutSeconds: null }]);
  });

  it('answers a document for a crate that offers nothing', async () =>
  {
    const { outcome } = await buildShapes({ success: true, value: { kind: 'loaded', functions: [], types: [] } });

    expect(getSpecValue(outcome).document).toMatchObject({ name: 'acme__shapes', functions: [], types: [] });
  });

  it('words rejected sources as its caller says', async () =>
  {
    const { outcome } = await buildShapes({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{ crateName: packageNameSchema.parse('numbers'), message: 'expected `;`', place: null }],
      },
    });

    expect(getSpecError(outcome)).toEqual({
      code: 'build-failed',
      message: 'The compiler rejects the source of @acme/shapes 1.2.0:\n  numbers: expected `;`',
      fix: 'Take another version.',
    });
  });

  it('passes on a run that fails', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;

    expect(getSpecError((await buildShapes({ success: false, error: failure })).outcome)).toEqual(failure);
  });

  it('throws where a run without a timeout ends at one', async () =>
  {
    await expect(buildShapes({ success: true, value: { kind: 'timed-out', timeoutSeconds: 1 } }))
      .rejects.toThrow('A run without a timeout was stopped by one.');
  });
});
