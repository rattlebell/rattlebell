import type { RegistryClient } from '@rattlebell/contract/client';
import type { ListedCompilerArchive } from '@rattlebell/contract/listed-toolchains';

import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import { compilerArchiveNames } from '@rattlebell/archive/compiler-archive-rules';
import { createRegistryClient } from '@rattlebell/contract/client';
import { compilerKeySchema, compilerKeyToIdentity } from '@rattlebell/contract/compilers';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { findProvingToolchain } from './proving-toolchain.ts';
import { createStdoutLog } from './stdout-log.ts';
import { prepareToolchainFolder, TOOLCHAINS_FOLDER_PATH } from './toolchain-folder.ts';

const loadPublicArchive = async (
  registryClient: RegistryClient,
  archive: ListedCompilerArchive,
): Promise<RegistryObjectLoad> =>
{
  const answered = await registryClient.fetchCompilerArchive(archive);

  if (!answered.success)
  {
    return { kind: 'failed', reason: answered.error.message };
  }

  const stream = toArchiveStream({
    response: answered.value,
    archiveText: `the archive of the ${compilerArchiveNames[archive.kind]}`,
  });

  return stream.success ? { kind: 'found', body: stream.value } : { kind: 'failed', reason: stream.error.message };
};

// Puts the toolchain of a compiler into the image while the image is built, so no check with it downloads one. It takes
// the archives from the public routes, so it needs no credential, and answers the exit code.
export const prepareToolchain = async (compilerKeyText: string): Promise<number> =>
{
  const log = createStdoutLog(null);
  const compilerKey = compilerKeySchema.safeParse(compilerKeyText);

  if (!compilerKey.success)
  {
    log('toolchain-not-prepared', { reason: `${compilerKeyText} is no key of a compiler` });

    return 1;
  }

  const registryClient = createRegistryClient({ baseUrl: PRODUCTION_ORIGIN, fetch: fetch, token: null });
  const listed = await registryClient.toolchains.getToolchainList({});

  if (!listed.success)
  {
    log('toolchain-not-prepared', { reason: listed.error.message });

    return 1;
  }

  const toolchain = findProvingToolchain(listed.value.toolchains, compilerKeyToIdentity(compilerKey.data));

  if (toolchain === null)
  {
    log('toolchain-not-prepared', {
      reason: `the registry lists no toolchain with a proof kit for ${compilerKey.data}`,
    });

    return 1;
  }

  const folder = await prepareToolchainFolder({
    toolchain: toolchain,
    toolchainsFolderPath: TOOLCHAINS_FOLDER_PATH,
    loadArchive: (archive) =>
    {
      return loadPublicArchive(registryClient, archive);
    },
  });

  if (folder.kind === 'failed')
  {
    log('toolchain-not-prepared', { reason: folder.reason });

    return 1;
  }

  log('toolchain-prepared', { folderPath: folder.folderPath });

  return 0;
};
