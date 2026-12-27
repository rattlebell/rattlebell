import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { PackagePrograms } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { DependencyProgramNames, RunCallRest } from './run-choice.ts';

import { getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  listSortedPackageNames,
} from '@rattlebell/contract/names';
import { namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { toOneLine } from './foreign-text.ts';
import { chooseProgram } from './program-choice.ts';
import { formatDependencyCall } from './run-choice.ts';

// A direct dependency and the programs a project that depends on it can start.
export type DependencyPrograms = DependencyProgramNames & {
  // For the build of the dependency, which reports the faults too.
  programs: PackagePrograms;
};

export type DependencyProgram = {
  dependency: DependencyPrograms;
  programName: ProgramName;
};

type DependencyProgramChoiceFound = DependencyProgram & {
  kind: 'found';
};

// The program is missing, and a fault of the folder can be why.
type DependencyProgramChoiceFaulty = {
  kind: 'faulty';
  dependency: DependencyPrograms;
};

export type DependencyProgramChoice = DependencyProgramChoiceFound | DependencyProgramChoiceFaulty;

// The call that asks for a program, which a fix names again with another package or program.
type ProgramCall = {
  // As a person typed it.
  wantedName: string;
  call: RunCallRest;
};

// The manifests of the packages the project itself lists, by name. The lockfile holds each of them, as
// buildInstalledProofProject makes sure.
export const listDirectDependencyManifests = (
  installed: Pick<InstalledCrates, 'project' | 'crateManifests'>,
): ProjectManifest[] =>
{
  return listSortedPackageNames(getDirectDependencies(installed.project.manifest)).map((name) =>
  {
    const manifest = findOwnEntry(installed.crateManifests, name);

    if (manifest === null)
    {
      throw new Error(`The installed crates do not hold the dependency ${name}.`);
    }

    return manifest;
  });
};

export const nameDependencyPrograms = (
  manifest: Pick<ProjectManifest, 'name' | 'version' | 'root'>,
  // As loadFolderPrograms of lib/crate-manifests.ts reads them.
  loadedPrograms: PackagePrograms,
): DependencyPrograms =>
{
  // A fault quotes the name of a file, which the author of the dependency chose.
  const programs = { ...loadedPrograms, faults: loadedPrograms.faults.map(toOneLine) };
  const named = namePackagePrograms({ manifest: manifest, programs: programs });
  const isLibrary = named.rootProgramName === null;

  return {
    name: manifest.name,
    version: manifest.version,
    programs: programs,
    programNames: isLibrary ? named.programNames : [],
    faults: isLibrary ? named.programs.faults : [],
  };
};

const buildSeveralDependenciesError = ({ wantedName, call }: ProgramCall, found: DependencyProgram[]): BellError =>
{
  const packageTexts = found.map(({ dependency }) =>
  {
    return formatPackageVersionDisplayName(dependency.name, dependency.version);
  });
  const callTexts = found.map(({ dependency, programName }) =>
  {
    return `\`${formatDependencyCall({ call: call, packageName: dependency.name, programName: programName })}\``;
  });
  const argumentsText = call.hasProgramArguments ? ', each with the same arguments' : '';

  return {
    code: 'invalid-request',
    message: `Several dependencies of the project have a program "${wantedName}": ${packageTexts.join(', ')}.`,
    fix: `Name the package it comes from: ${callTexts.join(' or ')}${argumentsText}.`,
  };
};

// null where no dependency has a program of the name.
export const findDependencyProgram = (
  params: ProgramCall & { dependencies: DependencyPrograms[]; },
): BellResult<DependencyProgram | null> =>
{
  const found = params.dependencies.flatMap((dependency): DependencyProgram[] =>
  {
    const programName = dependency.programNames.find((name) => name === params.wantedName);

    return programName === undefined ? [] : [{ dependency: dependency, programName: programName }];
  });

  return found.length > 1
    ? { success: false, error: buildSeveralDependenciesError(params, found) }
    : { success: true, value: found[0] ?? null };
};

export const buildNoDependencyError = (params: {
  packageName: PackageName;
  call: RunCallRest;
  // Every direct one.
  dependencies: DependencyPrograms[];
}): BellError =>
{
  const wantedText = formatPackageDisplayName(params.packageName);
  const addCall = ['bell add', ...params.call.registryOptionWords, wantedText].join(' ');
  const addText = `run \`${addCall}\` first`;

  if (params.dependencies.length === 0)
  {
    return {
      code: 'program-not-found',
      message: `${wantedText} is no direct dependency of the project, which has none.`,
      fix: `To run a program of ${wantedText}, ${addText}.`,
    };
  }

  const namesText = formatPackageDisplayNames(params.dependencies.map((dependency) => dependency.name));

  return {
    code: 'program-not-found',
    message: `${wantedText} is no direct dependency of the project. It has ${namesText}.`,
    fix: `Name one of them behind \`--package\`, or ${addText}.`,
  };
};

const buildNoProgramError = (dependency: DependencyPrograms, dependencies: DependencyPrograms[]): BellError =>
{
  const packageText = formatPackageVersionDisplayName(dependency.name, dependency.version);
  const names = dependencies.filter((entry) => entry.programNames.length > 0).map((entry) => entry.name);
  const otherWayText = 'leave out `--package` to run a script or a program of the project itself';

  return {
    code: 'program-not-found',
    message:
      `${packageText} brings no program to a project that depends on it. Only a library brings any, each in a folder below bins/.`,
    fix: names.length === 0
      ? `No dependency of the project brings one, so ${otherWayText}.`
      : `Name a dependency that brings one, of ${formatPackageDisplayNames(names)}, or ${otherWayText}.`,
  };
};

export const chooseDependencyProgram = (
  params: ProgramCall & {
    packageName: PackageName;
    dependencies: DependencyPrograms[];
  },
): BellResult<DependencyProgramChoice> =>
{
  const dependency = params.dependencies.find((entry) => entry.name === params.packageName);

  if (dependency === undefined)
  {
    return { success: false, error: buildNoDependencyError(params) };
  }

  const isMissing = !dependency.programNames.some((name) => name === params.wantedName);

  if (isMissing && dependency.faults.length > 0)
  {
    return { success: true, value: { kind: 'faulty', dependency: dependency } };
  }

  const [firstName, ...otherNames] = dependency.programNames;

  if (firstName === undefined)
  {
    return { success: false, error: buildNoProgramError(dependency, params.dependencies) };
  }

  const programName = chooseProgram({
    packageName: dependency.name,
    programNames: [firstName, ...otherNames],
    wantedName: params.wantedName,
    packageText: formatPackageVersionDisplayName(dependency.name, dependency.version),
    formatCall: (name) => formatDependencyCall({ call: params.call, packageName: dependency.name, programName: name }),
    unknownNameCode: 'program-not-found',
  });

  return programName.success
    ? { success: true, value: { kind: 'found', dependency: dependency, programName: programName.value } }
    : programName;
};

export const formatDependencyProgramNotice = (program: DependencyProgram): string =>
{
  const packageText = formatPackageVersionDisplayName(program.dependency.name, program.dependency.version);

  return `${program.programName} is a program of ${packageText}, built on this machine from its installed source. It is not the file the registry proved.`;
};
