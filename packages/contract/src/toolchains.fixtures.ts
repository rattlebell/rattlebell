import type { ListedArchive } from './listed-toolchains.ts';
import type { IndexToolchain, RattleRevision } from './toolchains.ts';

import { buildSpecToolchainBuild } from './listed-toolchains.fixtures.ts';

// An entry of the toolchain index, every build of it finished when the toolchain was verified.
export const buildSpecIndexToolchain = (params: {
  rattle: RattleRevision;
  verifiedAt: string;
  archive: ListedArchive;
  // null lists the toolchain without a kit.
  proofKit: ListedArchive | null;
}): IndexToolchain =>
{
  const indexToolchain: IndexToolchain = {
    rattle: params.rattle,
    target: 'x86_64-linux',
    integrity: params.archive.integrity,
    sizeBytes: params.archive.sizeBytes,
    verifiedAt: params.verifiedAt,
    builds: [
      buildSpecToolchainBuild('build-1', params.verifiedAt),
      buildSpecToolchainBuild('build-2', params.verifiedAt),
    ],
  };

  if (params.proofKit !== null)
  {
    indexToolchain.proofKit = {
      ...params.proofKit,
      build: buildSpecToolchainBuild('kit-build-1', params.verifiedAt),
    };
  }

  return indexToolchain;
};
