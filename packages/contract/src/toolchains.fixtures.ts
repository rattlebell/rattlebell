import type { IndexToolchain, RattleRevision, ToolchainBuild } from './toolchains.ts';
import type { Integrity } from './versions.ts';

type SpecArchive = {
  integrity: Integrity;
  sizeBytes: number;
};

const buildSpecBuild = (id: string, finishedAt: string): ToolchainBuild =>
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

// A tested toolchain in the input form of the index document. Its ids, its digest, and its counts are made up: the
// registry has built none yet.
export const TESTED_TOOLCHAIN_FIXTURE = {
  rattle: '0123456789abcdef0123456789abcdef01234567',
  target: 'aarch64-darwin',
  port: {
    repository: 'https://github.com/example/rattle-port',
    commit: '89abcdef0123456789abcdef0123456789abcdef',
    license: 'GPL-3.0-only',
    programLicense: 'GPL-3.0-only',
  },
  integrity: 'sha256-LCa0a2j/xo/5m0U8HTBBNBNCLXBkg7+g+YpeiGJm564=',
  sizeBytes: 104_857_600,
  publishedAt: '2026-12-23T10:00:00Z',
  proofReach: 'mir',
  testRun: {
    id: 'test-run-1',
    passedCount: 900,
    failedCount: 20,
    skippedCount: 20,
    finishedAt: '2026-12-23T09:50:00Z',
  },
  builds: [
    { id: 'mac-run-1', availabilityZone: 'zone-a', cpuModel: 'Apple M4', finishedAt: '2026-12-23T09:00:00Z' },
  ],
};
