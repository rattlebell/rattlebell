import { describe, expect, it } from 'vitest';

import { rattleRevisionSchema, toolchainIndexDocumentSchema, toolchainTargetSchema } from './toolchains.ts';

const RATTLE_REVISION = '0123456789abcdef0123456789abcdef01234567';

const TOOLCHAIN_BUILD = {
  id: 'run-1',
  availabilityZone: 'eu-central-1a',
  cpuModel: 'AMD EPYC 7R13 Processor',
  finishedAt: '2026-12-19T09:40:00Z',
};

const SECOND_TOOLCHAIN_BUILD = { ...TOOLCHAIN_BUILD, id: 'run-2', availabilityZone: 'eu-central-1b' };

const INDEX_TOOLCHAIN = {
  rattle: RATTLE_REVISION,
  target: 'x86_64-linux',
  integrity: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
  sizeBytes: 104_857_600,
  verifiedAt: '2026-12-19T10:00:00Z',
  builds: [TOOLCHAIN_BUILD, SECOND_TOOLCHAIN_BUILD],
};

describe('rattleRevisionSchema', () =>
{
  it.each([RATTLE_REVISION, '0'.repeat(40), 'f'.repeat(40)])('accepts %s', (text) =>
  {
    expect(rattleRevisionSchema.safeParse(text).success).toBe(true);
  });

  it.each([
    RATTLE_REVISION.toUpperCase(),
    RATTLE_REVISION.slice(0, 7),
    RATTLE_REVISION.slice(0, 39),
    `${RATTLE_REVISION}0`,
    'a'.repeat(64),
    'g'.repeat(40),
    ` ${RATTLE_REVISION}`,
    `${RATTLE_REVISION}\n`,
    'main',
    '',
  ])('refuses %j', (text) =>
  {
    expect(rattleRevisionSchema.safeParse(text).success).toBe(false);
  });
});

describe('toolchainTargetSchema', () =>
{
  it('accepts x86_64-linux', () =>
  {
    expect(toolchainTargetSchema.safeParse('x86_64-linux').success).toBe(true);
  });

  it.each(['aarch64-linux', 'x86_64-darwin', 'x86_64-unknown-linux-gnu', ''])('refuses %j', (text) =>
  {
    expect(toolchainTargetSchema.safeParse(text).success).toBe(false);
  });
});

describe('toolchainIndexDocumentSchema', () =>
{
  const threeBuildToolchain = { ...INDEX_TOOLCHAIN, builds: [...INDEX_TOOLCHAIN.builds, TOOLCHAIN_BUILD] };

  it.each([
    { case: 'no toolchain', document: { toolchains: [] } },
    { case: 'a verified toolchain', document: { toolchains: [INDEX_TOOLCHAIN] } },
    { case: 'a toolchain of three builds', document: { toolchains: [threeBuildToolchain] } },
  ])('accepts a document of $case', (testCase) =>
  {
    expect(toolchainIndexDocumentSchema.parse(testCase.document)).toEqual(testCase.document);
  });

  it('drops the fields it does not know, at every level', () =>
  {
    const builds = [{ ...TOOLCHAIN_BUILD, region: 'eu-central-1' }, SECOND_TOOLCHAIN_BUILD];
    const document = {
      toolchains: [{ ...INDEX_TOOLCHAIN, builds: builds, channel: 'main' }],
      generatedAt: '2026-12-19T10:00:00Z',
    };

    expect(toolchainIndexDocumentSchema.parse(document)).toEqual({ toolchains: [INDEX_TOOLCHAIN] });
  });

  const emptyIdBuilds = [{ ...TOOLCHAIN_BUILD, id: '' }, SECOND_TOOLCHAIN_BUILD];
  const unfinishedBuilds = [{ ...TOOLCHAIN_BUILD, finishedAt: 'today' }, SECOND_TOOLCHAIN_BUILD];

  it.each([
    { case: 'a single build', toolchain: { ...INDEX_TOOLCHAIN, builds: [TOOLCHAIN_BUILD] } },
    { case: 'no build', toolchain: { ...INDEX_TOOLCHAIN, builds: [] } },
    { case: 'a build with an empty id', toolchain: { ...INDEX_TOOLCHAIN, builds: emptyIdBuilds } },
    { case: 'a build that finished at no datetime', toolchain: { ...INDEX_TOOLCHAIN, builds: unfinishedBuilds } },
    { case: 'an abbreviated commit', toolchain: { ...INDEX_TOOLCHAIN, rattle: RATTLE_REVISION.slice(0, 7) } },
    { case: 'another target', toolchain: { ...INDEX_TOOLCHAIN, target: 'aarch64-linux' } },
    { case: 'an integrity of another digest', toolchain: { ...INDEX_TOOLCHAIN, integrity: 'sha512-AAAA' } },
    { case: 'a size of zero', toolchain: { ...INDEX_TOOLCHAIN, sizeBytes: 0 } },
    { case: 'a verifiedAt that is no datetime', toolchain: { ...INDEX_TOOLCHAIN, verifiedAt: '19.12.2026' } },
  ])('refuses a toolchain with $case', (testCase) =>
  {
    expect(toolchainIndexDocumentSchema.safeParse({ toolchains: [testCase.toolchain] }).success).toBe(false);
  });
});
