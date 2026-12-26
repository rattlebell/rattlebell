import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';

import { buildSpecAnthropicCompiler, buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { describe, expect, it } from 'vitest';

import { findProvingToolchain } from './proving-toolchain.ts';

const compiler = buildSpecFoundationCompiler();
const importedAt = '2026-12-20T10:00:00.000Z';

const builtToolchain: ListedToolchain = {
  kind: 'built',
  compiler: buildSpecAnthropicCompiler(),
  archive: SPEC_BUILD_ARCHIVE,
  builds: [],
  verifiedAt: importedAt,
};

describe('findProvingToolchain', () =>
{
  it('answers the hashes and both archives of the compiler', () =>
  {
    const toolchains = [
      buildSpecImportedToolchain({
        compiler: buildSpecFoundationCompiler('0.1.0-preview.4', 'd'.repeat(40)),
        importedAt: importedAt,
        proofKit: SPEC_PROOF_KIT_ARCHIVE,
      }),
      buildSpecImportedToolchain({ compiler: compiler, importedAt: importedAt, proofKit: SPEC_PROOF_KIT_ARCHIVE }),
    ];

    expect(findProvingToolchain(toolchains, compiler)).toEqual({
      compiler: compiler,
      integrities: {
        compilerIntegrity: SPEC_COMPILER_INTEGRITY,
        buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
        proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
      },
      archives: {
        'build': { compiler: compiler, kind: 'build', ...SPEC_BUILD_ARCHIVE },
        'proof-kit': { compiler: compiler, kind: 'proof-kit', ...SPEC_PROOF_KIT_ARCHIVE },
      },
    });
  });

  it.each([
    { title: 'the list lacks', toolchains: [], compiler: compiler },
    {
      title: 'the list holds without a proof kit',
      toolchains: [buildSpecImportedToolchain({ compiler: compiler, importedAt: importedAt, proofKit: null })],
      compiler: compiler,
    },
    {
      title: 'the registry built itself',
      toolchains: [builtToolchain],
      compiler: buildSpecAnthropicCompiler(),
    },
  ])('answers null for a compiler $title', (testCase) =>
  {
    expect(findProvingToolchain(testCase.toolchains, testCase.compiler)).toBeNull();
  });
});
