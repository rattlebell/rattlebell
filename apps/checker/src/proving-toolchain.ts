import type { CheckProvenance } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type {
  CompilerArchive,
  ListedArchive,
  ListedToolchain,
  ToolchainIntegrities,
} from '@rattlebell/contract/listed-toolchains';

import { isSameCompiler } from '@rattlebell/contract/compilers';
import { getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';

export type ProvingToolchainArchive = CompilerArchive & Pick<ListedArchive, 'sizeBytes'>;

// A toolchain the registry lists with its proof kit, so a proof can run with it.
export type ProvingToolchain = {
  compiler: CompilerIdentity;
  integrities: Pick<CheckProvenance, keyof ToolchainIntegrities>;
  archives: Record<CompilerArchive['kind'], ProvingToolchainArchive>;
};

// null where the registry lists the compiler without a proof kit or not at all.
export const findProvingToolchain = (
  toolchains: ListedToolchain[],
  compiler: CompilerIdentity,
): ProvingToolchain | null =>
{
  const toolchain = toolchains
    .filter((listed) => listed.kind === 'imported')
    .find((imported) => isSameCompiler(imported.compiler, compiler));

  if (toolchain === undefined || toolchain.archives.proofKit === null)
  {
    return null;
  }

  return {
    compiler: toolchain.compiler,
    integrities: {
      ...getToolchainIntegrities(toolchain),
      proofKitIntegrity: toolchain.archives.proofKit.integrity,
    },
    archives: {
      'build': { compiler: toolchain.compiler, kind: 'build', ...toolchain.archives.build },
      'proof-kit': { compiler: toolchain.compiler, kind: 'proof-kit', ...toolchain.archives.proofKit },
    },
  };
};
