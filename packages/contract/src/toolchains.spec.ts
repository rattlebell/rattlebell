import { describe, expect, it } from 'vitest';

import type { ToolchainIndexDocument } from './toolchains.ts';

import { TESTED_TOOLCHAIN_FIXTURE } from './toolchains.fixtures.ts';

import {
  getNewestToolchainProvedLibraryCrateCount,
  getTestedToolchainBuildEvidence,
  indexTestedToolchainSchema,
  isSameToolchain,
  listProofKits,
  rattleRevisionSchema,
  toolchainIdentitySchema,
  toolchainIndexDocumentSchema,
  toolchainTargetSchema,
} from './toolchains.ts';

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

const PROOF_KIT = {
  integrity: 'sha256-QjmWZPf5/iM6T/dqIXiEgIzJ3a9LYGdq67Nswew/3Ho=',
  sizeBytes: 4_294_967_296,
  build: { ...TOOLCHAIN_BUILD, id: 'run-3', finishedAt: '2026-12-19T12:00:00Z' },
};

const LIBRARY_CRATES = ['access', 'alloc', 'arena', 'bump', 'core', 'global', 'heap', 'os', 'std'];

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

  it.each(['aarch64-darwin', 'aarch64-linux', 'x86_64-darwin', 'x86_64-unknown-linux-gnu', ''])('refuses %j', (text) =>
  {
    expect(toolchainTargetSchema.safeParse(text).success).toBe(false);
  });
});

describe('isSameToolchain', () =>
{
  it('compares the commit and the target, whatever else the two values hold', () =>
  {
    const toolchain = toolchainIdentitySchema.parse({ rattle: RATTLE_REVISION, target: 'x86_64-linux' });
    const checkOfToolchain = { ...toolchain, state: 'accepted' };
    const otherCommit = { ...toolchain, rattle: rattleRevisionSchema.parse('f'.repeat(40)) };

    expect(isSameToolchain(toolchain, checkOfToolchain)).toBe(true);
    expect(isSameToolchain(toolchain, otherCommit)).toBe(false);
  });
});

describe('toolchainIndexDocumentSchema', () =>
{
  const threeBuildToolchain = { ...INDEX_TOOLCHAIN, builds: [...INDEX_TOOLCHAIN.builds, TOOLCHAIN_BUILD] };

  it.each([
    { case: 'no toolchain', document: { toolchains: [] } },
    { case: 'a verified toolchain', document: { toolchains: [INDEX_TOOLCHAIN] } },
    { case: 'a toolchain of three builds', document: { toolchains: [threeBuildToolchain] } },
    { case: 'a toolchain with a proof kit', document: { toolchains: [{ ...INDEX_TOOLCHAIN, proofKit: PROOF_KIT }] } },
    {
      case: 'a proof kit that names its library crates',
      document: {
        toolchains: [{ ...INDEX_TOOLCHAIN, proofKit: { ...PROOF_KIT, provedLibraryCrates: LIBRARY_CRATES } }],
      },
    },
  ])('accepts a document of $case', (testCase) =>
  {
    expect(toolchainIndexDocumentSchema.parse(testCase.document)).toEqual({
      ...testCase.document,
      testedToolchains: [],
    });
  });

  it('drops the fields it does not know, at every level', () =>
  {
    const builds = [{ ...TOOLCHAIN_BUILD, region: 'eu-central-1' }, SECOND_TOOLCHAIN_BUILD];
    const document = {
      toolchains: [{ ...INDEX_TOOLCHAIN, builds: builds, channel: 'main' }],
      generatedAt: '2026-12-19T10:00:00Z',
    };

    expect(toolchainIndexDocumentSchema.parse(document)).toEqual({
      toolchains: [INDEX_TOOLCHAIN],
      testedToolchains: [],
    });
  });

  it('drops a toolchain of a target it does not know and one named by no commit, whatever else each holds', () =>
  {
    const document = {
      toolchains: [
        { ...INDEX_TOOLCHAIN, target: 'aarch64-linux', builds: 'proved-once' },
        INDEX_TOOLCHAIN,
        { ...INDEX_TOOLCHAIN, rattle: '1.0.0' },
        { ...INDEX_TOOLCHAIN, rattle: RATTLE_REVISION.slice(0, 7) },
      ],
    };

    expect(toolchainIndexDocumentSchema.parse(document)).toEqual({
      toolchains: [INDEX_TOOLCHAIN],
      testedToolchains: [],
    });
  });

  it('drops a toolchain of the target of a port from the verified ones', () =>
  {
    const document = { toolchains: [{ ...INDEX_TOOLCHAIN, target: 'aarch64-darwin' }, INDEX_TOOLCHAIN] };

    expect(toolchainIndexDocumentSchema.parse(document)).toEqual({
      toolchains: [INDEX_TOOLCHAIN],
      testedToolchains: [],
    });
  });

  it('drops a toolchain without a target, since the list always named one and only an old check stands for x86-64', () =>
  {
    const document = { toolchains: [{ ...INDEX_TOOLCHAIN, target: undefined }, INDEX_TOOLCHAIN] };

    expect(toolchainIndexDocumentSchema.parse(document)).toEqual({
      toolchains: [INDEX_TOOLCHAIN],
      testedToolchains: [],
    });
  });

  const emptyIdBuilds = [{ ...TOOLCHAIN_BUILD, id: '' }, SECOND_TOOLCHAIN_BUILD];
  const unfinishedBuilds = [{ ...TOOLCHAIN_BUILD, finishedAt: 'today' }, SECOND_TOOLCHAIN_BUILD];

  it.each([
    { case: 'a single build', toolchain: { ...INDEX_TOOLCHAIN, builds: [TOOLCHAIN_BUILD] } },
    { case: 'no build', toolchain: { ...INDEX_TOOLCHAIN, builds: [] } },
    { case: 'a build with an empty id', toolchain: { ...INDEX_TOOLCHAIN, builds: emptyIdBuilds } },
    { case: 'a build that finished at no datetime', toolchain: { ...INDEX_TOOLCHAIN, builds: unfinishedBuilds } },
    { case: 'an integrity of another digest', toolchain: { ...INDEX_TOOLCHAIN, integrity: 'sha512-AAAA' } },
    { case: 'a size of zero', toolchain: { ...INDEX_TOOLCHAIN, sizeBytes: 0 } },
    { case: 'a verifiedAt that is no datetime', toolchain: { ...INDEX_TOOLCHAIN, verifiedAt: '19.12.2026' } },
    { case: 'a proof kit of null', toolchain: { ...INDEX_TOOLCHAIN, proofKit: null } },
    {
      case: 'a proof kit without its build',
      toolchain: { ...INDEX_TOOLCHAIN, proofKit: { integrity: PROOF_KIT.integrity, sizeBytes: PROOF_KIT.sizeBytes } },
    },
    { case: 'a proof kit of size zero', toolchain: { ...INDEX_TOOLCHAIN, proofKit: { ...PROOF_KIT, sizeBytes: 0 } } },
    {
      case: 'a proof kit of another digest',
      toolchain: { ...INDEX_TOOLCHAIN, proofKit: { ...PROOF_KIT, integrity: 'sha512-AAAA' } },
    },
    {
      case: 'a proved library crate that is no crate name',
      toolchain: { ...INDEX_TOOLCHAIN, proofKit: { ...PROOF_KIT, provedLibraryCrates: ['core', 'Std'] } },
    },
  ])('refuses a toolchain with $case', (testCase) =>
  {
    expect(toolchainIndexDocumentSchema.safeParse({ toolchains: [testCase.toolchain] }).success).toBe(false);
  });
});

describe('the tested toolchains of toolchainIndexDocumentSchema', () =>
{
  const parseTested = (testedToolchains: unknown): ToolchainIndexDocument =>
  {
    return toolchainIndexDocumentSchema.parse({ toolchains: [INDEX_TOOLCHAIN], testedToolchains: testedToolchains });
  };

  it('stand in a list of their own, beside the verified ones', () =>
  {
    expect(parseTested([TESTED_TOOLCHAIN_FIXTURE])).toEqual({
      toolchains: [INDEX_TOOLCHAIN],
      testedToolchains: [TESTED_TOOLCHAIN_FIXTURE],
    });
  });

  it.each([
    { case: 'a target added later', change: { target: 'aarch64-linux' } },
    { case: 'a proof reach added later', change: { proofReach: 'everything' } },
    { case: 'no port', change: { port: undefined } },
  ])('drop an entry with $case and keep every other toolchain', (testCase) =>
  {
    const document = parseTested([{ ...TESTED_TOOLCHAIN_FIXTURE, ...testCase.change }, TESTED_TOOLCHAIN_FIXTURE]);

    expect(document).toEqual({ toolchains: [INDEX_TOOLCHAIN], testedToolchains: [TESTED_TOOLCHAIN_FIXTURE] });
  });
});

describe('indexTestedToolchainSchema', () =>
{
  const port = TESTED_TOOLCHAIN_FIXTURE.port;
  const testRun = TESTED_TOOLCHAIN_FIXTURE.testRun;

  it.each(['none', 'mir', 'machine-code', 'executable'])('accepts the proof reach %s', (proofReach) =>
  {
    expect(indexTestedToolchainSchema.safeParse({ ...TESTED_TOOLCHAIN_FIXTURE, proofReach: proofReach }).success)
      .toBe(true);
  });

  it('accepts a port that puts no code of its own into a program', () =>
  {
    const toolchain = { ...TESTED_TOOLCHAIN_FIXTURE, port: { ...port, programLicense: null } };

    expect(indexTestedToolchainSchema.safeParse(toolchain).success).toBe(true);
  });

  it.each([
    { case: 'the verified target', change: { target: 'x86_64-linux' } },
    { case: 'no proof reach', change: { proofReach: undefined } },
    { case: 'no test run', change: { testRun: undefined } },
    {
      case: 'a test run that passed nothing',
      change: { testRun: { ...testRun, passedCount: 0 } },
    },
    { case: 'no build', change: { builds: [] } },
    { case: 'a control character in the id of the test run', change: { testRun: { ...testRun, id: 'run\u001b[2J' } } },
    { case: 'a control character in the id of a build', change: { builds: [{ ...TOOLCHAIN_BUILD, id: '\u001b[2J' }] } },
    {
      case: 'a control character in the availability zone of a build',
      change: { builds: [{ ...TOOLCHAIN_BUILD, availabilityZone: 'zone\n' }] },
    },
    {
      case: 'a character that reorders text in the CPU model of a build',
      change: { builds: [{ ...TOOLCHAIN_BUILD, cpuModel: 'Apple \u202eM4' }] },
    },
    { case: 'an abbreviated commit of the port', change: { port: { ...port, commit: '89abcde' } } },
    { case: 'a port without https', change: { port: { ...port, repository: 'http://github.com/example/port' } } },
    {
      case: 'a control character in the repository',
      change: { port: { ...port, repository: `https://github.com/example/${String.fromCodePoint(0x1b)}port` } },
    },
    { case: 'a license that is no SPDX expression', change: { port: { ...port, license: 'GPL' } } },
    {
      case: 'a port that leaves out the license of its programs',
      change: { port: { ...port, programLicense: undefined } },
    },
  ])('refuses $case', (testCase) =>
  {
    expect(indexTestedToolchainSchema.safeParse({ ...TESTED_TOOLCHAIN_FIXTURE, ...testCase.change }).success)
      .toBe(false);
  });
});

describe('getTestedToolchainBuildEvidence', () =>
{
  it.each([
    { case: 'one build', builds: [TOOLCHAIN_BUILD], evidence: 'single-build' },
    { case: 'one build listed twice', builds: [TOOLCHAIN_BUILD, TOOLCHAIN_BUILD], evidence: 'single-build' },
    { case: 'two builds', builds: [TOOLCHAIN_BUILD, SECOND_TOOLCHAIN_BUILD], evidence: 'reproduced' },
  ])('reads $case as $evidence', (testCase) =>
  {
    expect(getTestedToolchainBuildEvidence({ builds: testCase.builds })).toBe(testCase.evidence);
  });
});

describe('listProofKits', () =>
{
  it('lists the kit of each toolchain in the order of the list, and passes over a toolchain without one', () =>
  {
    const otherRattle = 'f'.repeat(40);
    const otherKit = { ...PROOF_KIT, integrity: INDEX_TOOLCHAIN.integrity, sizeBytes: 7 };
    const document = toolchainIndexDocumentSchema.parse({
      toolchains: [
        { ...INDEX_TOOLCHAIN, rattle: otherRattle, proofKit: otherKit },
        { ...INDEX_TOOLCHAIN, rattle: 'e'.repeat(40) },
        { ...INDEX_TOOLCHAIN, proofKit: PROOF_KIT },
      ],
    });

    expect(listProofKits(document.toolchains)).toEqual([
      { target: 'x86_64-linux', rattle: otherRattle, proofKitIntegrity: otherKit.integrity, sizeBytes: 7 },
      {
        target: 'x86_64-linux',
        rattle: RATTLE_REVISION,
        proofKitIntegrity: PROOF_KIT.integrity,
        sizeBytes: PROOF_KIT.sizeBytes,
      },
    ]);
  });
});

describe('getNewestToolchainProvedLibraryCrateCount', () =>
{
  const parseToolchains = (toolchains: unknown[]): ToolchainIndexDocument =>
  {
    return toolchainIndexDocumentSchema.parse({ toolchains: toolchains });
  };

  const provingToolchain = { ...INDEX_TOOLCHAIN, proofKit: { ...PROOF_KIT, provedLibraryCrates: LIBRARY_CRATES } };
  const olderProvingToolchain = { ...provingToolchain, verifiedAt: '2026-12-01T10:00:00Z' };

  it('counts the library crates the kit of the newest toolchain names', () =>
  {
    expect(getNewestToolchainProvedLibraryCrateCount(parseToolchains([provingToolchain]))).toBe(9);
  });

  it('counts a crate named twice once', () =>
  {
    const twiceNamed = { ...INDEX_TOOLCHAIN, proofKit: { ...PROOF_KIT, provedLibraryCrates: ['core', 'std', 'core'] } };

    expect(getNewestToolchainProvedLibraryCrateCount(parseToolchains([twiceNamed]))).toBe(2);
  });

  it.each([
    { case: 'no toolchain', toolchains: [] },
    { case: 'a newest toolchain without a kit', toolchains: [INDEX_TOOLCHAIN, olderProvingToolchain] },
    {
      case: 'a newest kit that names no crates',
      toolchains: [{ ...INDEX_TOOLCHAIN, proofKit: PROOF_KIT }, olderProvingToolchain],
    },
  ])('has no figure for $case', (testCase) =>
  {
    expect(getNewestToolchainProvedLibraryCrateCount(parseToolchains(testCase.toolchains))).toBeNull();
  });
});
