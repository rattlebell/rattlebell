import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { BuildOutcome } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema } from '@rattlebell/contract/names';

import { getSpecError } from '../testing/bell-result.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecProofSystem } from '../testing/proof-system.ts';
import { buildPrograms } from './project-build.ts';

// A release build of crates that belong to no project of the user.
const loadSpecBuildError = async (answer: BellResult<BuildOutcome>): Promise<BellError> =>
{
  const specProofSystem = createSpecProofSystem({ buildProject: () => Promise.resolve(answer) });
  const { compiler, ...integrities } = specLockedRelease;

  const built = await buildPrograms({
    proofSystem: specProofSystem.buildProofSystem({
      route: { kind: 'native', pythonPath: '/usr/bin/python3' },
      commandText: 'bell run',
    }),
    run: {
      project: { crates: [], programs: { found: [], faults: [] } },
      toolchain: { compiler: compiler, integrities: integrities, folderPath: '/toolchain' },
      reportLine: () => null,
    },
    mode: 'release',
    workFolderPath: '/work',
    sourcesText: 'the source of serve 1.0.0',
    rejectedFix: 'Run it on x86-64 Linux.',
    failedBuildFix: null,
  });

  return getSpecError(built);
};

describe('buildPrograms', () =>
{
  it('words rejected sources as its caller says', async () =>
  {
    const error = await loadSpecBuildError({
      success: true,
      value: {
        kind: 'sources-rejected',
        errors: [{ crateName: packageNameSchema.parse('serve'), message: 'expected `;`', place: null }],
      },
    });

    expect(error).toEqual({
      code: 'build-failed',
      message: 'The compiler rejects the source of serve 1.0.0:\n  serve: expected `;`',
      fix: 'Run it on x86-64 Linux.',
    });
  });

  it('passes on a failed release build where its caller has no other fix', async () =>
  {
    const failure = { code: 'build-failed', message: 'The disk is full.', fix: 'Free some space.' } as const;

    expect(await loadSpecBuildError({ success: false, error: failure })).toEqual(failure);
  });
});
