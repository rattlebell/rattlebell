import type { RegistryClient } from '@rattlebell/contract/client';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { Result } from '@rattlebell/contract/errors';

import type { ProvingToolchain } from './proving-toolchain.ts';

import { formatCompilerKey } from '@rattlebell/contract/compilers';

import { findProvingToolchain } from './proving-toolchain.ts';

export const loadProvingToolchain = async (
  registryClient: RegistryClient,
  compiler: CompilerIdentity,
): Promise<Result<ProvingToolchain, string>> =>
{
  const listed = await registryClient.toolchains.getToolchainList({});

  if (!listed.success)
  {
    return { success: false, error: listed.error.message };
  }

  const toolchain = findProvingToolchain(listed.value.toolchains, compiler);

  if (toolchain === null)
  {
    return {
      success: false,
      error: `the registry lists no toolchain with a proof kit for ${formatCompilerKey(compiler)}`,
    };
  }

  return { success: true, value: toolchain };
};
