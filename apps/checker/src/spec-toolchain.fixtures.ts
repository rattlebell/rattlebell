import type { Result } from '@rattlebell/contract/errors';
import type { ListedArchive, ListedCompilerArchive } from '@rattlebell/contract/listed-toolchains';

import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProvingToolchain } from './proving-toolchain.ts';

import { Readable } from 'node:stream';

import {
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';

import { checkIdentity } from './checked-packages.fixtures.ts';
import { findProvingToolchain } from './proving-toolchain.ts';
import { prepareToolchainFolder } from './toolchain-folder.ts';

export const toolchainArchives = {
  'build': buildZstdArchive([
    ...compilerBuildFixtureEntries,
    // An empty file stands for the released tool, whose bytes no spec holds.
    { path: 'cargo_rattle.py', type: 'File', mode: 0o644, body: '' },
  ]),
  'proof-kit': buildZstdArchive(compilerProofKitFixtureEntries),
};

const listArchive = (bytes: Buffer): ListedArchive =>
{
  return { integrity: computeIntegrity(bytes), sizeBytes: bytes.length };
};

// The toolchain of the spec check as the registry lists it, with the hashes of toolchainArchives.
export const listedToolchain = buildSpecImportedToolchain({
  compiler: checkIdentity.compiler,
  importedAt: '2026-12-20T10:00:00.000Z',
  build: listArchive(toolchainArchives.build),
  proofKit: listArchive(toolchainArchives['proof-kit']),
});

export const getSpecToolchain = (): ProvingToolchain =>
{
  const toolchain = findProvingToolchain([listedToolchain], checkIdentity.compiler);

  if (toolchain === null)
  {
    throw new Error('The spec lists its toolchain without a proof kit.');
  }

  return toolchain;
};

export const loadSpecArchive = (archive: ListedCompilerArchive): Promise<RegistryObjectLoad> =>
{
  return Promise.resolve({ success: true, value: Readable.from([toolchainArchives[archive.kind]]) });
};

export const prepareSpecToolchain = (
  toolchainsFolderPath: string,
  loadArchive: typeof loadSpecArchive = loadSpecArchive,
): Promise<Result<string, string>> =>
{
  return prepareToolchainFolder({
    toolchain: getSpecToolchain(),
    toolchainsFolderPath: toolchainsFolderPath,
    loadArchive: loadArchive,
  });
};

export const getReadyFolderPath = (folderPath: Result<string, string>): string =>
{
  if (!folderPath.success)
  {
    throw new Error(`The toolchain was not prepared: ${folderPath.error}.`);
  }

  return folderPath.value;
};
