import type { RegistryClient } from '@rattlebell/contract/client';
import type { ListedCompilerArchive } from '@rattlebell/contract/listed-toolchains';

import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import { compilerArchiveNames } from '@rattlebell/archive/compiler-archive-rules';
import { createRegistryClient } from '@rattlebell/contract/client';
import { compilerKeySchema, compilerKeyToIdentity } from '@rattlebell/contract/compilers';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { loadProvingToolchain } from './load-proving-toolchain.ts';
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
    return { success: false, error: answered.error.message };
  }

  const stream = toArchiveStream({
    response: answered.value,
    archiveText: `the archive of the ${compilerArchiveNames[archive.kind]}`,
  });

  return stream.success ? stream : { success: false, error: stream.error.message };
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

  // The build of an image has no settings of a check. The folder is named by the hashes of its archives, so a check with
  // another registry takes it only where that registry lists the same archives.
  const registryClient = createRegistryClient({ baseUrl: PRODUCTION_ORIGIN, fetch: fetch, token: null });
  const toolchain = await loadProvingToolchain(registryClient, compilerKeyToIdentity(compilerKey.data));

  if (!toolchain.success)
  {
    log('toolchain-not-prepared', { reason: toolchain.error });

    return 1;
  }

  const folderPath = await prepareToolchainFolder({
    toolchain: toolchain.value,
    toolchainsFolderPath: TOOLCHAINS_FOLDER_PATH,
    loadArchive: (archive) =>
    {
      return loadPublicArchive(registryClient, archive);
    },
  });

  if (!folderPath.success)
  {
    log('toolchain-not-prepared', { reason: folderPath.error });

    return 1;
  }

  log('toolchain-prepared', { folderPath: folderPath.value });

  return 0;
};
