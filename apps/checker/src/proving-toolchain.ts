import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { ListedCompilerArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { InstalledProofToolchain } from '@rattlebell/proof-system/proof-system';

import { isSameCompiler } from '@rattlebell/contract/compilers';
import { getCompilerArchives, getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';

// A toolchain the registry lists with its proof kit, so a proof can run once its archives are installed.
export type ProvingToolchain = Omit<InstalledProofToolchain, 'folderPath'> & {
  // The build archive and the proof kit.
  archives: ListedCompilerArchive[];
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

  if (toolchain === undefined)
  {
    return null;
  }

  const archives = getCompilerArchives(toolchain);

  if (archives.proofKit === null)
  {
    return null;
  }

  return {
    compiler: toolchain.compiler,
    integrities: { ...getToolchainIntegrities(toolchain), proofKitIntegrity: archives.proofKit.integrity },
    archives: [archives.build, archives.proofKit],
  };
};
