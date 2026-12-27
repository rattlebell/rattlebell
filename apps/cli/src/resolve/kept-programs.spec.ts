import type { CommandLook, ReadyCommand } from './kept-programs.ts';

import { describe, expect, it } from 'vitest';

import type { ProgramName } from '@rattlebell/contract/names';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandPlaceState } from '../lib/command-links.ts';
import type { KeptCommand, KeptPackage } from '../lib/kept-programs.ts';

import {
  buildCommandTakenError,
  findCommandState,
  listTakenCommands,
  planCommandLinks,
  selectRequestedPrograms,
} from './kept-programs.ts';

const HTTP = programNameSchema.parse('http');
const MIGRATE = programNameSchema.parse('migrate');
const SERVE = programNameSchema.parse('serve');
const PACKAGE_NAME = packageNameSchema.parse('acme__http');

const buildCommand = (name: ProgramName): KeptCommand =>
{
  return {
    name: name,
    integrity: computeIntegrity(Buffer.from(name)),
    origin: 'proved',
    linkPath: `/home/user/.local/bin/${name}`,
  };
};

const buildKeptPackage = (names: ProgramName[], packageName = 'acme__http'): KeptPackage =>
{
  return {
    registryUrl: 'https://registry.example',
    name: packageNameSchema.parse(packageName),
    version: versionSchema.parse('1.2.0'),
    dependencies: {},
    requestedPrograms: { kind: 'every' },
    commands: names.map(buildCommand),
  };
};

const buildLook = (
  name: ProgramName,
  placeState: CommandPlaceState,
  pathCommandPath: string | null = null,
): CommandLook =>
{
  return {
    name: name,
    linkPath: buildCommand(name).linkPath,
    placeState: placeState,
    pathCommandPath: pathCommandPath,
  };
};

const free: CommandPlaceState = { kind: 'free' };
const taken: CommandPlaceState = { kind: 'taken' };

const buildOwnLink = (targetPath: string): CommandPlaceState =>
{
  return { kind: 'own-link', targetPath: targetPath };
};

describe('findCommandState', () =>
{
  it.each([
    { placeState: buildOwnLink('/store/new'), programPath: '/store/new', state: 'linked' },
    { placeState: buildOwnLink('/store/old'), programPath: '/store/new', state: 'outdated' },
    { placeState: buildOwnLink('/store/new'), programPath: null, state: 'missing' },
    { placeState: free, programPath: '/store/new', state: 'missing' },
    { placeState: taken, programPath: '/store/new', state: 'replaced' },
  ])('answers $state for $placeState.kind and the file $programPath', ({ placeState, programPath, state }) =>
  {
    expect(findCommandState(placeState, programPath)).toBe(state);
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
      keptPackage: buildKeptPackage([HTTP]),
      // Two records with one name come from a hand alone; the own one counts.
      otherPackages: [buildKeptPackage([HTTP], 'acme__other')],
    };

    expect(listTakenCommands({ ...params, looks: [buildLook(HTTP, buildOwnLink('/store/old'))] })).toEqual([]);
    expect(listTakenCommands({ ...params, looks: [buildLook(HTTP, free)] })).toEqual([]);
    expect(listTakenCommands({ ...params, looks: [buildLook(HTTP, taken)] })).toEqual([
      { name: HTTP, holder: { kind: 'entry', path: '/home/user/.local/bin/http' } },
    ]);
  });

  it.each([
    {
      title: 'a link of bell that no record names',
      look: buildLook(HTTP, buildOwnLink('/store/http')),
      holder: { kind: 'entry', path: '/home/user/.local/bin/http' },
    },
    {
      title: 'a command the PATH finds',
      look: buildLook(HTTP, free, '/usr/bin/http'),
      holder: { kind: 'path-command', path: '/usr/bin/http' },
    },
    {
      title: 'another package, whose link the PATH finds too',
      look: buildLook(MIGRATE, buildOwnLink('/store/migrate'), '/home/user/.local/bin/migrate'),
      holder: { kind: 'kept-package', name: 'acme__other' },
    },
    { title: 'bell', look: buildLook(programNameSchema.parse('b'), free), holder: { kind: 'bell' } },
  ])('answers $title for a new name', ({ look, holder }) =>
  {
    const takenCommands = listTakenCommands({
      keptPackage: null,
      otherPackages: [buildKeptPackage([MIGRATE], 'acme__other')],
      looks: [look, buildLook(SERVE, free)],
    });

    expect(takenCommands).toEqual([{ name: look.name, holder: holder }]);
  });
});

describe('planCommandLinks', () =>
{
  it('deletes what the new record leaves out, creates, moves, and leaves what stands', () =>
  {
    const linked = programNameSchema.parse('linked');
    const readyCommands = [HTTP, SERVE, linked].map((name): ReadyCommand =>
    {
      return { command: buildCommand(name), programPath: `/store/new/${name}` };
    });
    const [http, serve] = readyCommands;

    expect(planCommandLinks({
      keptPackage: buildKeptPackage([HTTP, MIGRATE, linked]),
      readyCommands: readyCommands,
      looks: [
        buildLook(HTTP, buildOwnLink('/store/old/http')),
        buildLook(SERVE, free),
        buildLook(linked, buildOwnLink('/store/new/linked')),
      ],
    })).toEqual({
      linksToDelete: [buildCommand(MIGRATE)],
      linksToCreate: [serve],
      linksToMove: [http],
    });
  });
});

describe('buildCommandTakenError', () =>
{
  const params = {
    name: PACKAGE_NAME,
    packageText: '@acme/http 1.2.0',
    availableNames: [HTTP, SERVE],
    calls: {
      formatKeepCall: (name: ProgramName) => `keep ${name}`,
      formatRunCall: (name: ProgramName) => `run ${name}`,
    },
    takenCommands: [{ name: SERVE, holder: { kind: 'path-command' as const, path: '/usr/bin/serve' } }],
  };

  it('sends a package kept with every program through a remove, since --bin adds nothing to it', () =>
  {
    expect(buildCommandTakenError({ ...params, keptPackage: buildKeptPackage([HTTP]) }).fix).toBe(
      'Remove or rename the other command, then run the same command again. Or keep http alone: run `bell remove -g @acme/http`, then `keep http`.',
    );
  });

  it('names no program that the package holds already as the other one to keep', () =>
  {
    const keptPackage: KeptPackage = {
      ...buildKeptPackage([HTTP]),
      requestedPrograms: { kind: 'named', names: [HTTP] },
    };

    expect(buildCommandTakenError({ ...params, keptPackage: keptPackage }).fix).toBe(
      'Remove or rename the other command, then run the same command again.',
    );
  });
});
