import { describe, expect, it } from 'vitest';

import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import type { SpecProgramSet, SpecWithheldProgramCause } from '../testing/package-documents.ts';
import type { ResolvedPackage } from './published-package.ts';
import type { ProgramMachine, ProgramSupply } from './published-program.ts';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { UPDATE_FIX } from '@rattlebell/contract/site';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecWithheldProgram,
} from '../testing/package-documents.ts';
import { resolvePublishedPackage } from './published-package.ts';
import { choosePublishedProgram, findProgramSupply, listPublishedProgramNames } from './published-program.ts';

const SOURCE_URL = 'https://rattlebell.com/packages/@acme/http/1.2.0/source';
const BUILD_FIX = `Build the program from its source at ${SOURCE_URL} to run it on this machine.`;

const linuxMachine: ProgramMachine = { kind: 'runs', target: 'x86_64-linux' };
const macMachine: ProgramMachine = { kind: 'runs', target: 'aarch64-darwin' };
const otherMachine: ProgramMachine = {
  kind: 'runs-none',
  reason: 'this machine is x86-64 Linux without AVX2, which published programs need',
};

// The version 1.2.0 of @acme/http with these programs; null for a version whose registry lists no set.
const resolveWithPrograms = async (programs: SpecProgramSet['programs'] | null): Promise<ResolvedPackage> =>
{
  const document = buildSpecPackageDocumentFromVersions({
    name: 'acme__http',
    versions: [buildSpecPackageVersion({
      name: 'acme__http',
      version: '1.2.0',
      integrity: `sha256-${'A'.repeat(43)}=`,
      publishedAt: '2026-01-01T00:00:00.000Z',
      platform: programs === null ? 'accepted' : [buildSpecProgramCheck([{ dependencies: {}, programs: programs }])],
    })],
  });

  return getSpecValue(
    await resolvePublishedPackage({
      name: packageNameSchema.parse('acme__http'),
      version: null,
      loadDocument: () => Promise.resolve({ success: true, value: document }),
      now: new Date('2026-06-01T00:00:00.000Z'),
    }),
  );
};

const findSupply = async (params: {
  programs: SpecProgramSet['programs'];
  machine: ProgramMachine;
  // Left out or null, nobody named one.
  wantedTarget?: string | null;
}): Promise<BellResult<ProgramSupply>> =>
{
  return findProgramSupply({
    resolved: await resolveWithPrograms(params.programs),
    name: programNameSchema.parse('http'),
    wantedTarget: params.wantedTarget ?? null,
    machine: params.machine,
    sourceUrl: SOURCE_URL,
    commandText: 'bell x',
  });
};

const withhold = (cause: SpecWithheldProgramCause, target?: CompilerTarget): SpecProgramSet['programs'][number] =>
{
  return target === undefined
    ? buildSpecWithheldProgram({ name: 'http', cause: cause })
    : buildSpecWithheldProgram({ name: 'http', target: target, cause: cause });
};

const servedProgram = buildSpecServedProgram({ name: 'http' });
const builtSupply = { success: true, value: { kind: 'built', name: 'http', target: 'aarch64-darwin' } };

describe('listPublishedProgramNames', () =>
{
  it('answers each name once, the one of a withheld program too', async () =>
  {
    const resolved = await resolveWithPrograms([
      servedProgram,
      buildSpecServedProgram({ name: 'http', target: 'aarch64-darwin' }),
      buildSpecWithheldProgram({ name: 'serve', cause: { kind: 'file-missing' } }),
    ]);

    expect(getSpecValue(listPublishedProgramNames(resolved))).toEqual(['http', 'serve']);
  });

  it('names both reasons why a version has no set', async () =>
  {
    expect(getSpecError(listPublishedProgramNames(await resolveWithPrograms(null)))).toEqual({
      code: 'program-not-found',
      message:
        'The registry lists no program of @acme/http 1.2.0: it is a library, or it was proved before the registry kept programs.',
      fix:
        'Use a library in a project, with `bell add @acme/http`. For a program, name another version, or try later: a new version, or a new check of this one, can bring it. `bell info @acme/http` lists the versions.',
    });
  });

  it('asks for a newer bell where the set holds no program this one knows', async () =>
  {
    expect(getSpecError(listPublishedProgramNames(await resolveWithPrograms([])))).toEqual({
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
    const resolved = await resolveWithPrograms(names.map((name) => buildSpecServedProgram({ name: name })));

    return choosePublishedProgram({
      resolved: resolved,
      programNames: getSpecValue(listPublishedProgramNames(resolved)),
      wantedName: wantedName,
      commandText: 'bell x',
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
      fix: 'Name one of them, such as `bell x --bin http @acme/http`.',
    });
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
    const macProgram = buildSpecServedProgram({ name: 'http', target: 'aarch64-darwin' });
    const supply = await findSupply({ programs: [servedProgram, macProgram], machine: macMachine });

    expect(supply).toEqual({ success: true, value: { kind: 'proved', program: macProgram } });
  });

  it.each([
    { machine: linuxMachine, targets: 'x86_64-linux' },
    { machine: macMachine, targets: 'x86_64-linux, aarch64-darwin' },
    { machine: otherMachine, targets: 'x86_64-linux' },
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

  it('refuses the target of a Mac on a machine that builds none', async () =>
  {
    const error = getSpecError(
      await findSupply({ programs: [servedProgram], machine: linuxMachine, wantedTarget: 'aarch64-darwin' }),
    );

    expect(error.code).toBe('program-not-found');
  });

  it('says why a machine runs none, before the cause of a withheld program, and links the source', async () =>
  {
    const error = getSpecError(
      await findSupply({ programs: [withhold({ kind: 'file-missing' })], machine: otherMachine }),
    );

    expect(error).toEqual({
      code: 'host-unsupported',
      message:
        'bell x cannot run the program http of @acme/http 1.2.0 here: this machine is x86-64 Linux without AVX2, which published programs need.',
      fix: BUILD_FIX,
    });
  });

  it('says that there is no program for the machine where it exists for another one alone', async () =>
  {
    const error = getSpecError(
      await findSupply({
        programs: [buildSpecServedProgram({ name: 'http', target: 'aarch64-darwin' })],
        machine: linuxMachine,
      }),
    );

    expect(error).toEqual({
      code: 'program-not-found',
      message:
        '@acme/http 1.2.0 has no program http for x86-64 Linux, which this machine is. It has one for aarch64-darwin.',
      fix: BUILD_FIX,
    });
  });

  it('refuses the target of another machine', async () =>
  {
    const error = getSpecError(
      await findSupply({ programs: [servedProgram], machine: macMachine, wantedTarget: 'x86_64-linux' }),
    );

    expect(error).toEqual({
      code: 'host-unsupported',
      message:
        'The target x86_64-linux of the program http of @acme/http 1.2.0 runs on x86-64 Linux alone, and this machine is macOS on Apple silicon.',
      fix: `Leave out --target to take the program for this machine. Its source is at ${SOURCE_URL} to read.`,
    });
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

  it.each<{ title: string; cause: SpecWithheldProgramCause; }>([
    {
      title: 'a license that is not open',
      cause: { kind: 'license-not-open', name: 'json', version: '1.1.0', license: 'GPL-3.0-only' },
    },
    { title: 'a missing license text', cause: { kind: 'license-text-missing', name: 'json', version: '1.1.0' } },
    { title: 'a missing file', cause: { kind: 'file-missing' } },
  ])('builds on a Mac what the registry only does not pass on for $title', async (example) =>
  {
    const programs = [withhold(example.cause), withhold(example.cause, 'aarch64-darwin')];

    expect(await findSupply({ programs: programs, machine: macMachine })).toEqual(builtSupply);
  });

  it.each<{ title: string; cause: SpecWithheldProgramCause; message: string; }>([
    { title: 'blocked', cause: { kind: 'blocked', message: 'Steals tokens.' }, message: '("Steals tokens.")' },
    { title: 'withheld for a cause it does not know', cause: null, message: 'a reason this bell does not know' },
  ])('builds nothing on a Mac that is $title for another target', async (example) =>
  {
    const error = getSpecError(await findSupply({ programs: [withhold(example.cause)], machine: macMachine }));

    expect(error.code).toBe('program-not-found');
    expect(error.message).toContain(example.message);
  });

  it('takes no served file of a program that is blocked for another target', async () =>
  {
    const programs = [servedProgram, withhold({ kind: 'blocked', message: 'Steals tokens.' }, 'aarch64-darwin')];

    expect(getSpecError(await findSupply({ programs: programs, machine: linuxMachine })).message)
      .toContain('took back');
  });
});
