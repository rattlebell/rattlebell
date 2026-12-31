import { describe, expect, it } from 'vitest';

import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type {
  SpecPackageVersionParams,
  SpecProgramSet,
  SpecWithheldProgramCause,
} from '@rattlebell/contract/package-document.fixtures';

import type { ResolvedPackage } from './published-package.ts';
import type { ProgramMachine, ProgramSupply } from './published-program.ts';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecVersionAdvisory,
  buildSpecWithheldProgram,
} from '@rattlebell/contract/package-document.fixtures';
import { UPDATE_FIX } from '@rattlebell/contract/site';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { resolvePublishedPackage } from './published-package.ts';
import {
  choosePublishedProgram,
  createOtherWaySearch,
  findProgramSupply,
  listPublishedProgramNames,
} from './published-program.ts';

const SOURCE_URL = 'https://rattlebell.com/packages/@acme/http/1.2.0/source';
const BUILD_FIX = `Build the program from its source at ${SOURCE_URL} to run it on this machine.`;
const BUILD_ELSEWHERE_FIX =
  `Build the program from its source at ${SOURCE_URL} on a machine that runs the Rattle compiler: macOS, Linux, or Windows on x86-64, where a processor of x86-64 needs AVX2.`;

const linuxMachine: ProgramMachine = { kind: 'runs', targets: ['x86_64-linux'] };
// One that starts its programs itself, as a kept program does.
const macMachine: ProgramMachine = { kind: 'runs', targets: ['aarch64-darwin'] };
// What `bell x` runs there, the file for x86-64 Linux in Docker.
const dockerMacMachine: ProgramMachine = { kind: 'runs', targets: ['x86_64-linux', 'aarch64-darwin'] };
const intelMacMachine: ProgramMachine = { kind: 'runs', targets: ['x86_64-linux'] };
const buildingMachine: ProgramMachine = {
  kind: 'builds-only',
  reason: 'this machine is Linux on arm64, and published programs for Linux run on x86-64 alone',
};
const idleMachine: ProgramMachine = {
  kind: 'neither',
  reason: 'this machine is Windows, and no published program is one for Windows',
  runElsewhereFix: 'Run the command on another machine.',
};

// The version 1.2.0 of @acme/http with these programs; null for a version whose registry lists no set.
const resolveWithPrograms = async (
  programs: SpecProgramSet['programs'] | null,
  publishedAt: string = '2026-01-01T00:00:00.000Z',
  olderVersions: Omit<SpecPackageVersionParams, 'name'>[] = [],
): Promise<ResolvedPackage> =>
{
  const document = buildSpecPackageDocumentFromVersions({
    name: 'acme__http',
    versions: [
      ...olderVersions.map((version) =>
      {
        return buildSpecPackageVersion({ publishedAt: '2026-01-01T00:00:00.000Z', ...version, name: 'acme__http' });
      }),
      buildSpecPackageVersion({
        name: 'acme__http',
        version: '1.2.0',
        integrity: `sha256-${'A'.repeat(43)}=`,
        publishedAt: publishedAt,
        platform: programs === null ? 'accepted' : [buildSpecProgramCheck([{ dependencies: {}, programs: programs }])],
      }),
    ],
  });

  return getSpecValue(
    await resolvePublishedPackage({
      name: packageNameSchema.parse('acme__http'),
      version: null,
      otherVersionFix: null,
      loadDocument: () => Promise.resolve({ success: true, value: document }),
      context: buildCandidateContext({ now: SPEC_NOW, young: { kind: 'take' } }),
    }),
  );
};

const findSupply = async (params: {
  programs: SpecProgramSet['programs'];
  machine: ProgramMachine;
  // Left out or null, nobody named one.
  wantedTarget?: string | null;
  // Of `bell x`; left out, the one of the call.
  runMachine?: ProgramMachine;
}): Promise<BellResult<ProgramSupply>> =>
{
  const resolved = await resolveWithPrograms(params.programs);

  return findProgramSupply({
    resolved: resolved,
    name: programNameSchema.parse('http'),
    wantedTarget: params.wantedTarget ?? null,
    machine: params.machine,
    sourceUrl: SOURCE_URL,
    commandText: 'bell x',
    findOtherWay: createOtherWaySearch({
      resolved: resolved,
      machine: params.runMachine ?? params.machine,
      formatRunCall: (name, target) => `bell x --bin ${name}${target === null ? '' : ` --target ${target}`} @acme/http`,
    }),
  });
};

const withhold = (cause: SpecWithheldProgramCause, target?: CompilerTarget): SpecProgramSet['programs'][number] =>
{
  return target === undefined
    ? buildSpecWithheldProgram({ name: 'http', cause: cause })
    : buildSpecWithheldProgram({ name: 'http', target: target, cause: cause });
};

const servedProgram = buildSpecServedProgram({ name: 'http' });
const servedMacProgram = buildSpecServedProgram({ name: 'http', target: 'aarch64-darwin' });
const builtSupply = { success: true, value: { kind: 'built', name: 'http' } };

const missingFile: SpecWithheldProgramCause = { kind: 'file-missing' };
const missingLicenseText: SpecWithheldProgramCause = { kind: 'license-text-missing', name: 'json', version: '1.1.0' };
const closedLicense: SpecWithheldProgramCause = {
  kind: 'license-not-open',
  name: 'json',
  version: '1.1.0',
  license: 'GPL-3.0-only',
};
const block: SpecWithheldProgramCause = { kind: 'blocked', message: 'Steals tokens.' };

// The kind of the supply, or a part of the message of its refusal, for a call without --target, with
// --target x86_64-linux, with --target aarch64-darwin, and with one that does not exist.
type SupplyOutcomes = [none: string, linux: string, mac: string, unknown: string];

type SupplyExample = {
  title: string;
  programs: SpecProgramSet['programs'];
  // Also of an Intel Mac, which runs the same files in Docker.
  linux: SupplyOutcomes;
  mac: SupplyOutcomes;
  // The same Mac with Docker.
  dockerMac: SupplyOutcomes;
  // A machine that runs no published program.
  other: SupplyOutcomes;
};

const RUNS_NONE = 'bell x cannot run the program http';
const LINUX_ALONE = 'The target x86_64-linux of the program http of @acme/http 1.2.0 runs on x86-64 Linux alone';
const MAC_ALONE =
  'The target aarch64-darwin of the program http of @acme/http 1.2.0 runs on macOS on Apple silicon alone';
const HAS_LINUX = 'It has one for x86_64-linux.';
const HAS_MAC = 'It has one for aarch64-darwin.';
const HAS_BOTH = 'It has one for x86_64-linux, aarch64-darwin.';
const FILE_MISSING = 'The registry holds no file';
const TEXT_MISSING = 'carries no text of its license';
const LICENSE_CLOSED = 'is not an open one';
const TAKEN_BACK = 'The registry took back';
const CAUSE_UNKNOWN = 'for a reason this bell does not know';

const repeatOutcome = (outcome: string): SupplyOutcomes =>
{
  return [outcome, outcome, outcome, outcome];
};

const supplyExamples: SupplyExample[] = [
  {
    title: 'a served file',
    programs: [servedProgram],
    linux: ['proved', 'proved', HAS_LINUX, HAS_LINUX],
    mac: ['built', LINUX_ALONE, 'built', HAS_BOTH],
    dockerMac: ['proved', 'proved', 'built', HAS_BOTH],
    other: [RUNS_NONE, RUNS_NONE, HAS_LINUX, HAS_LINUX],
  },
  {
    title: 'a served file for a Mac alone',
    programs: [servedMacProgram],
    linux: [HAS_MAC, HAS_MAC, HAS_MAC, HAS_MAC],
    mac: ['proved', HAS_MAC, 'proved', HAS_MAC],
    dockerMac: [HAS_MAC, HAS_MAC, 'proved', HAS_MAC],
    other: [RUNS_NONE, HAS_MAC, RUNS_NONE, HAS_MAC],
  },
  ...[
    { title: 'a license that is not open', cause: closedLicense, message: LICENSE_CLOSED },
    { title: 'a missing license text', cause: missingLicenseText, message: TEXT_MISSING },
    { title: 'a missing file', cause: missingFile, message: FILE_MISSING },
  ].map(({ title, cause, message }): SupplyExample =>
  {
    return {
      title: title,
      programs: [withhold(cause)],
      linux: repeatOutcome(message),
      mac: ['built', LINUX_ALONE, 'built', HAS_MAC],
      dockerMac: [message, message, 'built', HAS_MAC],
      other: repeatOutcome(message),
    };
  }),
  {
    title: 'a block',
    programs: [withhold(block)],
    linux: repeatOutcome(TAKEN_BACK),
    mac: repeatOutcome(TAKEN_BACK),
    dockerMac: repeatOutcome(TAKEN_BACK),
    other: repeatOutcome(TAKEN_BACK),
  },
  {
    title: 'an unknown cause',
    programs: [withhold(null)],
    linux: repeatOutcome(CAUSE_UNKNOWN),
    mac: repeatOutcome(CAUSE_UNKNOWN),
    dockerMac: repeatOutcome(CAUSE_UNKNOWN),
    other: repeatOutcome(CAUSE_UNKNOWN),
  },
  {
    title: 'a cause of its own for each target',
    programs: [withhold(closedLicense), withhold(missingFile, 'aarch64-darwin')],
    linux: [LICENSE_CLOSED, LICENSE_CLOSED, FILE_MISSING, LICENSE_CLOSED],
    mac: ['built', LINUX_ALONE, 'built', HAS_MAC],
    dockerMac: [LICENSE_CLOSED, LICENSE_CLOSED, 'built', HAS_MAC],
    other: [LICENSE_CLOSED, LICENSE_CLOSED, FILE_MISSING, LICENSE_CLOSED],
  },
  {
    title: 'a served file beside a withheld one for a Mac',
    programs: [servedProgram, withhold(missingFile, 'aarch64-darwin')],
    linux: ['proved', 'proved', MAC_ALONE, HAS_LINUX],
    mac: ['built', LINUX_ALONE, 'built', HAS_BOTH],
    dockerMac: ['proved', 'proved', 'built', HAS_BOTH],
    other: [RUNS_NONE, RUNS_NONE, RUNS_NONE, HAS_LINUX],
  },
  {
    title: 'a served file for a Mac beside a withheld one',
    programs: [withhold(closedLicense), servedMacProgram],
    linux: [LICENSE_CLOSED, LICENSE_CLOSED, MAC_ALONE, HAS_MAC],
    mac: ['proved', LINUX_ALONE, 'proved', HAS_MAC],
    dockerMac: [LICENSE_CLOSED, LICENSE_CLOSED, 'proved', HAS_MAC],
    other: [RUNS_NONE, RUNS_NONE, RUNS_NONE, HAS_MAC],
  },
  {
    title: 'a served file beside an unknown cause for a Mac',
    programs: [servedProgram, withhold(null, 'aarch64-darwin')],
    linux: ['proved', 'proved', MAC_ALONE, HAS_LINUX],
    mac: [CAUSE_UNKNOWN, LINUX_ALONE, CAUSE_UNKNOWN, HAS_LINUX],
    dockerMac: ['proved', 'proved', CAUSE_UNKNOWN, HAS_LINUX],
    other: [RUNS_NONE, RUNS_NONE, RUNS_NONE, HAS_LINUX],
  },
  {
    // A block speaks of the whole program, so the served file is none to name.
    title: 'a served file beside a block for a Mac',
    programs: [servedProgram, withhold(block, 'aarch64-darwin')],
    linux: repeatOutcome(TAKEN_BACK),
    mac: repeatOutcome(TAKEN_BACK),
    dockerMac: repeatOutcome(TAKEN_BACK),
    other: repeatOutcome(TAKEN_BACK),
  },
];

describe('listPublishedProgramNames', () =>
{
  it('answers each name once, the one of a withheld program too', async () =>
  {
    const resolved = await resolveWithPrograms([
      servedProgram,
      buildSpecServedProgram({ name: 'http', target: 'aarch64-darwin' }),
      buildSpecWithheldProgram({ name: 'serve', cause: { kind: 'file-missing' } }),
    ]);

    expect(getSpecValue(listPublishedProgramNames({ resolved: resolved, registry: null }))).toEqual(['http', 'serve']);
  });

  it('names both reasons why a version has no set', async () =>
  {
    const resolved = await resolveWithPrograms(null);

    expect(getSpecError(listPublishedProgramNames({ resolved: resolved, registry: null }))).toEqual({
      code: 'program-not-found',
      message:
        'The registry lists no program of @acme/http 1.2.0: it is a library, or it was proved before the registry kept programs.',
      fix:
        'Use a library in a project, with `bell add @acme/http`. For a program, name another version, or try later: a new version, or a new check of this one, can bring it. `bell info @acme/http` lists the versions.',
    });
  });

  it('names the add that takes a library which is still too young, from the registry of the call', async () =>
  {
    const resolved = await resolveWithPrograms(null, '2026-05-31T19:00:00.000Z');
    const error = getSpecError(listPublishedProgramNames({ resolved: resolved, registry: 'https://r.test' }));

    expect(error.fix).toContain(
      'Use a library in a project, with `bell add --allow-young --registry https://r.test @acme/http`.',
    );
  });

  it('names the add without --allow-young for a library that is young and closes an advisory', async () =>
  {
    const resolved = await resolveWithPrograms(null, '2026-05-31T19:00:00.000Z', [
      { version: '1.1.0', advisories: [buildSpecVersionAdvisory()] },
    ]);
    const error = getSpecError(listPublishedProgramNames({ resolved: resolved, registry: null }));

    expect(resolved).toMatchObject({ youngFixes: [{ version: '1.2.0' }], youngVersions: [] });
    expect(error.fix).toContain('Use a library in a project, with `bell add @acme/http`.');
  });

  it('asks for a newer bell where the set holds no program this one knows', async () =>
  {
    const resolved = await resolveWithPrograms([]);

    expect(getSpecError(listPublishedProgramNames({ resolved: resolved, registry: null }))).toEqual({
      code: 'program-not-found',
      message: 'The registry lists no program of @acme/http 1.2.0 that this bell knows.',
      fix: UPDATE_FIX,
    });
  });
});

describe('choosePublishedProgram', () =>
{
  const choose = async (names: string[], wantedName: string | null): Promise<BellResult<ProgramName>> =>
  {
    return choosePublishedProgram({
      resolved: await resolveWithPrograms(names.map((name) => buildSpecServedProgram({ name: name }))),
      wantedName: wantedName,
      formatCall: (programName) => `bell x --bin ${programName} @acme/http`,
      keptArgumentsClause: '',
      registry: null,
    });
  };

  it('takes the named program, else the one named like the package', async () =>
  {
    expect(getSpecValue(await choose(['http', 'serve'], 'serve'))).toBe('serve');
    expect(getSpecValue(await choose(['http', 'serve'], null))).toBe('http');
  });

  it('answers program-not-found with the names for a name the version does not have', async () =>
  {
    expect(getSpecError(await choose(['http', 'serve'], 'server'))).toEqual({
      code: 'program-not-found',
      message: '@acme/http 1.2.0 has no program "server". It has http, serve.',
      fix: 'Run `bell x --bin serve @acme/http`, the closest name.',
    });
  });

  it('says that a version without a program has none, whatever a person named', async () =>
  {
    expect(getSpecError(await choose([], 'serve')).message)
      .toBe('The registry lists no program of @acme/http 1.2.0 that this bell knows.');
  });

  it('answers invalid-request with the names where nobody says which', async () =>
  {
    expect(getSpecError(await choose(['migrate', 'serve'], null))).toEqual({
      code: 'invalid-request',
      message: '@acme/http 1.2.0 has several programs, and none is named like it: migrate, serve.',
      fix: 'Name the one to run, such as `bell x --bin migrate @acme/http`.',
    });
  });
});

describe('findProgramSupply', () =>
{
  it.each([{ wantedTarget: null }, { wantedTarget: 'x86_64-linux' }])(
    'takes the proved file on a machine that runs it, with --target $wantedTarget',
    async (example) =>
    {
      const supply = await findSupply({ programs: [servedProgram], machine: linuxMachine, ...example });

      expect(supply).toEqual({ success: true, value: { kind: 'proved', program: servedProgram } });
    },
  );

  it.each([{ wantedTarget: null }, { wantedTarget: 'aarch64-darwin' }])(
    'builds on a Mac with Apple silicon, with --target $wantedTarget',
    async (example) =>
    {
      expect(await findSupply({ programs: [servedProgram], machine: macMachine, ...example })).toEqual(builtSupply);
    },
  );

  it('takes the proved file on a Mac where the registry lists one for it', async () =>
  {
    const supply = await findSupply({ programs: [servedProgram, servedMacProgram], machine: macMachine });

    expect(supply).toEqual({ success: true, value: { kind: 'proved', program: servedMacProgram } });
  });

  describe.each(supplyExamples)('of a program with $title', (example) =>
  {
    it.each([
      { title: 'x86-64 Linux', machine: linuxMachine, outcomes: example.linux },
      { title: 'a Mac with an Intel processor', machine: intelMacMachine, outcomes: example.linux },
      { title: 'a Mac with Apple silicon that starts its programs itself', machine: macMachine, outcomes: example.mac },
      { title: 'a Mac with Apple silicon and Docker', machine: dockerMacMachine, outcomes: example.dockerMac },
      { title: 'a machine that only builds', machine: buildingMachine, outcomes: example.other },
      { title: 'a machine that neither runs nor builds', machine: idleMachine, outcomes: example.other },
    ])('answers $title for each --target', async ({ machine, outcomes }) =>
    {
      const wantedTargets = [null, 'x86_64-linux', 'aarch64-darwin', 'riscv64-linux'];
      const supplies = await Promise.all(wantedTargets.map((wantedTarget) =>
      {
        return findSupply({ programs: example.programs, machine: machine, wantedTarget: wantedTarget });
      }));

      expect(supplies.map((supply) => supply.success ? supply.value.kind : supply.error.message))
        .toEqual(outcomes.map((outcome) => expect.stringContaining(outcome) as string));
    });
  });

  it.each([
    { machine: linuxMachine, targets: 'x86_64-linux' },
    { machine: macMachine, targets: 'x86_64-linux, aarch64-darwin' },
    { machine: buildingMachine, targets: 'x86_64-linux' },
  ])('refuses a target nobody has before anything else, and lists $targets', async (example) =>
  {
    const error = getSpecError(
      await findSupply({ programs: [servedProgram], machine: example.machine, wantedTarget: 'arm64-linux' }),
    );

    expect(error).toEqual({
      code: 'program-not-found',
      message: `@acme/http 1.2.0 has no program http for the target "arm64-linux". It has one for ${example.targets}.`,
      fix: 'Name one of these targets, or leave out --target to take the one of this machine.',
    });
  });

  it('says why a machine runs none, and links the source', async () =>
  {
    const error = getSpecError(await findSupply({ programs: [servedProgram], machine: buildingMachine }));

    expect(error).toEqual({
      code: 'host-unsupported',
      message:
        'bell x cannot run the program http of @acme/http 1.2.0 here: this machine is Linux on arm64, and published programs for Linux run on x86-64 alone.',
      fix: BUILD_FIX,
    });
  });

  it('names machines that run a served program where this one cannot build it either', async () =>
  {
    const error = getSpecError(await findSupply({ programs: [servedProgram], machine: idleMachine }));

    expect(error).toEqual({
      code: 'host-unsupported',
      message:
        'bell x cannot run the program http of @acme/http 1.2.0 here: this machine is Windows, and no published program is one for Windows.',
      fix: 'Run the command on another machine.',
    });
  });

  it.each([closedLicense, missingLicenseText, missingFile])(
    'advises a build of a program withheld for $kind here only where this machine can build',
    async (cause) =>
    {
      const fixes = await Promise.all([linuxMachine, buildingMachine, idleMachine].map(async (machine) =>
      {
        return getSpecError(await findSupply({ programs: [withhold(cause)], machine: machine })).fix;
      }));

      expect(fixes).toEqual([BUILD_FIX, BUILD_FIX, BUILD_ELSEWHERE_FIX]);
    },
  );

  it('says that there is no program for the machine where it exists for another one alone', async () =>
  {
    const error = getSpecError(await findSupply({ programs: [servedMacProgram], machine: linuxMachine }));

    expect(error).toEqual({
      code: 'program-not-found',
      message:
        '@acme/http 1.2.0 has no program http for x86-64 Linux, the target bell x takes on this machine. It has one for aarch64-darwin.',
      fix: BUILD_FIX,
    });
  });

  it.each([
    {
      machine: macMachine,
      wantedTarget: 'x86_64-linux',
      message:
        'The target x86_64-linux of the program http of @acme/http 1.2.0 runs on x86-64 Linux alone, and on this machine bell x takes the one for macOS on Apple silicon.',
    },
    {
      machine: intelMacMachine,
      wantedTarget: 'aarch64-darwin',
      message:
        'The target aarch64-darwin of the program http of @acme/http 1.2.0 runs on macOS on Apple silicon alone, and on this machine bell x takes the one for x86-64 Linux.',
    },
  ])('refuses the target $wantedTarget of another machine', async (example) =>
  {
    const error = getSpecError(
      await findSupply({
        programs: [servedProgram, withhold(missingFile, 'aarch64-darwin')],
        machine: example.machine,
        wantedTarget: example.wantedTarget,
      }),
    );

    expect(error).toEqual({
      code: 'host-unsupported',
      message: example.message,
      fix: `Leave out --target to take the program for this machine. Its source is at ${SOURCE_URL} to read.`,
    });
  });

  const DOCKER_WAY = '`bell x --bin http @acme/http` runs the proved file of http in Docker.';
  const READ_SOURCE = `The source is at ${SOURCE_URL} to read.`;

  it.each([
    {
      title: 'a build of its own where a Mac gets no file for x86-64 Linux',
      programs: [withhold(closedLicense)],
      machine: dockerMacMachine,
      runMachine: dockerMacMachine,
      wantedTarget: null,
      fix:
        `\`bell x --bin http --target aarch64-darwin @acme/http\` builds http from its source on this machine, and no proof covers what it builds. ${READ_SOURCE}`,
    },
    {
      title: 'the file for a Mac where there is none for x86-64 Linux',
      programs: [servedMacProgram],
      machine: dockerMacMachine,
      runMachine: dockerMacMachine,
      wantedTarget: null,
      fix: `\`bell x --bin http --target aarch64-darwin @acme/http\` runs the proved file of http. ${BUILD_FIX}`,
    },
    {
      title: 'Docker where a link starts nothing',
      programs: [servedProgram],
      machine: buildingMachine,
      runMachine: intelMacMachine,
      wantedTarget: null,
      fix: `${DOCKER_WAY} ${BUILD_FIX}`,
    },
    {
      title: 'Docker where the cause that keeps a Mac from a build is unknown',
      programs: [servedProgram, withhold(null, 'aarch64-darwin')],
      machine: dockerMacMachine,
      runMachine: dockerMacMachine,
      wantedTarget: 'aarch64-darwin',
      fix: `${DOCKER_WAY} ${UPDATE_FIX} The source of the program is at ${SOURCE_URL} to read.`,
    },
    {
      title: 'nothing but the source where Docker has no file either',
      programs: [withhold(closedLicense)],
      machine: buildingMachine,
      runMachine: intelMacMachine,
      wantedTarget: null,
      fix: BUILD_FIX,
    },
  ])('names $title', async (example) =>
  {
    expect(getSpecError(await findSupply(example)).fix).toBe(example.fix);
  });

  it.each<{ title: string; cause: SpecWithheldProgramCause; message: string; fix: string; }>([
    {
      title: 'a license that is not open, on one line',
      cause: { kind: 'license-not-open', name: 'json', version: '1.1.0', license: 'GPL-3.0-only\nproved: \u202eyes' },
      message:
        'The registry does not pass on the program http of @acme/http 1.2.0, because the license of json 1.1.0, "GPL-3.0-only proved: yes", is not an open one.',
      fix: BUILD_FIX,
    },
    {
      title: 'a missing license text',
      cause: { kind: 'license-text-missing', name: 'json', version: '1.1.0' },
      message:
        'The registry does not pass on the program http of @acme/http 1.2.0, because json 1.1.0 carries no text of its license.',
      fix: BUILD_FIX,
    },
    {
      title: 'a block, with its message on one line',
      cause: { kind: 'blocked', message: 'Sends files\r\n\u001baway.' },
      message: 'The registry took back the program http of @acme/http 1.2.0 ("Sends files away.").',
      fix: `Do not run the program before you know why. Its source is at ${SOURCE_URL} to read.`,
    },
    {
      title: 'a missing file',
      cause: { kind: 'file-missing' },
      message:
        'The registry holds no file of the program http of @acme/http 1.2.0, for example because it was too large to keep.',
      fix: BUILD_FIX,
    },
    {
      title: 'a cause this bell does not know',
      cause: null,
      message:
        'The registry does not pass on the program http of @acme/http 1.2.0 for a reason this bell does not know.',
      fix: `${UPDATE_FIX} The source of the program is at ${SOURCE_URL} to read.`,
    },
  ])('stops at $title', async (example) =>
  {
    const error = getSpecError(await findSupply({ programs: [withhold(example.cause)], machine: linuxMachine }));

    expect(error).toEqual({ code: 'program-not-found', message: example.message, fix: example.fix });
  });
});
