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
