import type { CommandLook, PackageInError, ReadyCommand, StoredProgramState } from './kept-programs.ts';

import { describe, expect, it } from 'vitest';

import type { ProgramName } from '@rattlebell/contract/names';

import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';

import type { CommandPlaceState } from '../lib/command-links.ts';
import type { RequestedPrograms } from '../lib/kept-programs.ts';

import { buildSpecKeptCommand, buildSpecKeptPackage } from '../testing/kept-programs.ts';
import {
  buildCommandTakenError,
  buildRefusedProgramError,
  findCommandState,
  formatKeptUpdateCall,
  listTakenCommands,
  planCommandLinks,
  selectRequestedPrograms,
} from './kept-programs.ts';

const HTTP = programNameSchema.parse('http');
const MIGRATE = programNameSchema.parse('migrate');
const SERVE = programNameSchema.parse('serve');
const OTHER_PACKAGE_NAME = packageNameSchema.parse('acme__other');

const buildLook = (params: {
  name: ProgramName;
  placeState: CommandPlaceState;
  pathCommandPath?: string;
}): CommandLook =>
{
  return {
    name: params.name,
    linkPath: buildSpecKeptCommand(params.name).path,
    placeState: params.placeState,
    pathCommandPath: params.pathCommandPath ?? null,
  };
};

const free: CommandPlaceState = { kind: 'free' };
const taken: CommandPlaceState = { kind: 'taken' };
const whole: StoredProgramState = { kind: 'whole', path: '/store/new' };

const buildOwnLink = (targetPath: string): CommandPlaceState =>
{
  return { kind: 'own-link', targetPath: targetPath };
};

describe('findCommandState', () =>
{
  it.each([
    { placeState: buildOwnLink('/store/new'), programState: whole, state: 'linked' },
    { placeState: buildOwnLink('/store/old'), programState: whole, state: 'outdated' },
    { placeState: buildOwnLink('/store/new'), programState: { kind: 'missing' as const }, state: 'missing' },
    { placeState: buildOwnLink('/store/new'), programState: { kind: 'changed' as const }, state: 'replaced' },
    { placeState: free, programState: whole, state: 'missing' },
    { placeState: taken, programState: whole, state: 'replaced' },
  ])('answers $state for $placeState.kind and a $programState.kind file', ({ placeState, programState, state }) =>
  {
    expect(findCommandState(placeState, programState)).toBe(state);
  });
});

describe('formatKeptUpdateCall', () =>
{
  it.each([
    { registryUrl: 'https://registry.example', registryWord: 'https://registry.example' },
    { registryUrl: 'http://[::1]:3000', registryWord: "'http://[::1]:3000'" },
  ])('names the registry of the package as a shell reads it, $registryWord', ({ registryUrl, registryWord }) =>
  {
    expect(formatKeptUpdateCall(buildSpecKeptPackage({ registryUrl: registryUrl }))).toBe(
      `bell update -g --registry ${registryWord} @acme/http`,
    );
  });
});

describe('selectRequestedPrograms', () =>
{
  it('takes the whole set for every, and what is left of the named ones', () =>
  {
    expect(selectRequestedPrograms({ kind: 'every' }, [HTTP, SERVE])).toEqual([HTTP, SERVE]);
    expect(selectRequestedPrograms({ kind: 'named', names: [MIGRATE, SERVE] }, [HTTP, SERVE])).toEqual([SERVE]);
    expect(selectRequestedPrograms({ kind: 'named', names: [MIGRATE] }, [HTTP, SERVE])).toEqual([]);
  });
});

describe('listTakenCommands', () =>
{
  it('counts for a name the package holds only what stands at its own path', () =>
  {
    const params = {
      keptPackage: buildSpecKeptPackage({ commands: [buildSpecKeptCommand(HTTP)] }),
      // Two records with one name come from a hand alone; the own one counts.
      otherPackages: [buildSpecKeptPackage({ name: OTHER_PACKAGE_NAME, commands: [buildSpecKeptCommand(HTTP)] })],
    };
    const listTakenAt = (placeState: CommandPlaceState): ReturnType<typeof listTakenCommands> =>
    {
      return listTakenCommands({ ...params, looks: [buildLook({ name: HTTP, placeState: placeState })] });
    };

    expect(listTakenAt(buildOwnLink('/store/old'))).toEqual([]);
    expect(listTakenAt(free)).toEqual([]);
    expect(listTakenAt(taken)).toEqual([
      { name: HTTP, holder: { kind: 'entry', path: '/home/user/.local/bin/http' } },
    ]);
  });

  it.each([
    {
      title: 'a link of bell that no record names',
      look: buildLook({ name: HTTP, placeState: buildOwnLink('/store/http') }),
      holder: { kind: 'entry', path: '/home/user/.local/bin/http' },
    },
    {
      title: 'a command the PATH finds',
      look: buildLook({ name: HTTP, placeState: free, pathCommandPath: '/usr/bin/http' }),
      holder: { kind: 'path-command', path: '/usr/bin/http' },
    },
    {
      title: 'another package, whose link the PATH finds too',
      look: buildLook({
        name: MIGRATE,
        placeState: buildOwnLink('/store/migrate'),
        pathCommandPath: '/home/user/.local/bin/migrate',
      }),
      holder: { kind: 'kept-package', name: 'acme__other' },
    },
    {
      title: 'bell',
      look: buildLook({ name: programNameSchema.parse('b'), placeState: free }),
      holder: { kind: 'bell' },
    },
  ])('answers $title for a new name', ({ look, holder }) =>
  {
    const takenCommands = listTakenCommands({
      keptPackage: null,
      otherPackages: [buildSpecKeptPackage({ name: OTHER_PACKAGE_NAME, commands: [buildSpecKeptCommand(MIGRATE)] })],
      looks: [look, buildLook({ name: SERVE, placeState: free })],
    });

    expect(takenCommands).toEqual([{ name: look.name, holder: holder }]);
  });
});

describe('planCommandLinks', () =>
{
  it('deletes what the new record leaves out, places free ones before outdated ones, and leaves what stands', () =>
  {
    const linked = programNameSchema.parse('linked');
    const readyCommands = [HTTP, SERVE, linked].map((name): ReadyCommand =>
    {
      return { command: buildSpecKeptCommand(name), programPath: `/store/new/${name}` };
    });
    const [http, serve] = readyCommands;

    expect(planCommandLinks({
      keptPackage: buildSpecKeptPackage({ commands: [HTTP, MIGRATE, linked].map(buildSpecKeptCommand) }),
      readyCommands: readyCommands,
      looks: [
        buildLook({ name: HTTP, placeState: buildOwnLink('/store/old/http') }),
        buildLook({ name: SERVE, placeState: free }),
        buildLook({ name: linked, placeState: buildOwnLink('/store/new/linked') }),
      ],
    })).toEqual({
      linksToDelete: [buildSpecKeptCommand(MIGRATE)],
      linksToPlace: [serve, http],
    });
  });
});

const every: RequestedPrograms = { kind: 'every' };

const nameRequested = (...names: ProgramName[]): RequestedPrograms =>
{
  return { kind: 'named', names: names };
};

// Every other program of @acme/http in the place of the one that fails, serve.
const packageInError: PackageInError = {
  name: packageNameSchema.parse('acme__http'),
  packageText: '@acme/http 1.2.0',
  keptPackage: null,
  requestedPrograms: every,
  availableNames: [HTTP, MIGRATE, SERVE],
  calls: {
    formatKeepCall: (name) => `keep ${name}`,
    formatRunCall: (name) => `run ${name}`,
  },
};

describe('buildCommandTakenError', () =>
{
  it.each([
    {
      title: 'any other program with --bin where nothing is kept',
      keptPackage: null,
      requestedPrograms: every,
      fix: ' Or keep http or migrate with --bin, as in `keep http`.',
    },
    {
      title: 'only programs that are not kept yet beside kept ones that did not fail',
      keptPackage: buildSpecKeptPackage({ requestedPrograms: nameRequested(HTTP) }),
      requestedPrograms: nameRequested(HTTP, SERVE),
      fix: ' Or keep migrate with --bin, as in `keep migrate`.',
    },
    {
      title: 'a remove first where every program is kept, since --bin adds nothing to it',
      keptPackage: buildSpecKeptPackage({ requestedPrograms: every }),
      requestedPrograms: every,
      fix: ' Or keep http or migrate alone: run `bell remove -g @acme/http`, then `keep http`.',
    },
    {
      title: 'a remove first where the failed program is a kept one, since --bin asks for it again',
      keptPackage: buildSpecKeptPackage({ requestedPrograms: nameRequested(SERVE) }),
      requestedPrograms: nameRequested(SERVE, HTTP),
      fix: ' Or keep http alone: run `bell remove -g @acme/http`, then `keep http`.',
    },
    {
      title: 'a call after the remove for each kept program it takes away and for the new one',
      keptPackage: buildSpecKeptPackage({ requestedPrograms: nameRequested(HTTP, SERVE) }),
      requestedPrograms: nameRequested(HTTP, SERVE, MIGRATE),
      fix: ' Or keep http and migrate alone: run `bell remove -g @acme/http`, then `keep http`, then `keep migrate`.',
    },
    {
      title: 'the kept programs after the remove where a call asked for every one',
      keptPackage: buildSpecKeptPackage({ requestedPrograms: nameRequested(HTTP, SERVE) }),
      requestedPrograms: every,
      fix: ' Or keep http alone: run `bell remove -g @acme/http`, then `keep http`.',
    },
  ])('names $title', ({ keptPackage, requestedPrograms, fix }) =>
  {
    const error = buildCommandTakenError({
      ...packageInError,
      keptPackage: keptPackage,
      requestedPrograms: requestedPrograms,
      takenCommands: [{ name: SERVE, holder: { kind: 'path-command', path: '/usr/bin/serve' } }],
    });

    expect(error.fix).toBe(`Remove or rename the other command, then run the same command again.${fix}`);
  });

  it('names no other program where the package has none', () =>
  {
    const error = buildCommandTakenError({
      ...packageInError,
      keptPackage: buildSpecKeptPackage({ requestedPrograms: nameRequested(SERVE) }),
      requestedPrograms: nameRequested(SERVE),
      availableNames: [SERVE],
      takenCommands: [{ name: SERVE, holder: { kind: 'path-command', path: '/usr/bin/serve' } }],
    });

    expect(error.fix).toBe('Remove or rename the other command, then run the same command again.');
  });
});

describe('buildRefusedProgramError', () =>
{
  it.each([
    {
      title: 'asks for every one',
      requestedPrograms: every,
      fix: 'Or keep http alone: run `bell remove -g @acme/http`, then `keep http`.',
    },
    {
      title: 'names another one',
      requestedPrograms: nameRequested(HTTP, SERVE, MIGRATE),
      fix: 'Or keep http and migrate alone: run `bell remove -g @acme/http`, then `keep http`, then `keep migrate`.',
    },
  ])('sends a package kept with the refused program through a remove when a call $title', (testCase) =>
  {
    const error = buildRefusedProgramError({
      ...packageInError,
      keptPackage: buildSpecKeptPackage({
        requestedPrograms: nameRequested(HTTP, SERVE),
        commands: [buildSpecKeptCommand(HTTP), buildSpecKeptCommand(SERVE)],
      }),
      requestedPrograms: testCase.requestedPrograms,
      availableNames: [HTTP, MIGRATE],
      refusedName: SERVE,
      error: { code: 'program-not-found', message: 'It is blocked.', fix: 'Read why.' },
    });

    expect(error.fix).toBe(
      `Read why. The command serve stays as it is until \`bell remove -g @acme/http\`. ${testCase.fix}`,
    );
  });
});
