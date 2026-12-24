import type { z } from 'zod';

import type { IndexToolchain, RattleRevision, toolchainBuildSchema } from './toolchains.ts';
import type { Integrity } from './versions.ts';

type SpecArchive = {
  integrity: Integrity;
  sizeBytes: number;
};

const buildSpecBuild = (id: string, finishedAt: string): z.infer<typeof toolchainBuildSchema> =>
{
  return { id: id, availabilityZone: 'zone-a', cpuModel: 'Test CPU', finishedAt: finishedAt };
};

// An entry of the toolchain index, every build of it finished when the toolchain was verified.
export const buildSpecIndexToolchain = (params: {
  rattle: RattleRevision;
  verifiedAt: string;
  archive: SpecArchive;
  // null lists the toolchain without a kit.
  proofKit: SpecArchive | null;
}): IndexToolchain =>
{
  const indexToolchain: IndexToolchain = {
    rattle: params.rattle,
    target: 'x86_64-linux',
    integrity: params.archive.integrity,
    sizeBytes: params.archive.sizeBytes,
    verifiedAt: params.verifiedAt,
    builds: [buildSpecBuild('build-1', params.verifiedAt), buildSpecBuild('build-2', params.verifiedAt)],
  };

  if (params.proofKit !== null)
  {
    indexToolchain.proofKit = { ...params.proofKit, build: buildSpecBuild('kit-build-1', params.verifiedAt) };
  }

  return indexToolchain;
};
