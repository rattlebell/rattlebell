import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { PackagePrograms } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { BuildVariant } from './build-command.ts';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  listSortedPackageNames,
} from '@rattlebell/contract/names';
import { namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { buildNamedRunCommand } from './build-command.ts';
import { chooseProgram } from './program-choice.ts';

// A direct dependency and the programs a project that depends on it can start.
export type DependencyPrograms = {
  name: PackageName;
  // As installed.
  version: Version;
  // As they were loaded, for the build of the dependency.
  programs: PackagePrograms;
  // Empty where the root is a program, since no build takes such a package as a dependency.
  programNames: ProgramName[];
  // Each a sentence without its full stop; empty where the root is a program.
  faults: string[];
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
  variant: BuildVariant;
  programArguments: string[];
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
  programs: PackagePrograms,
): DependencyPrograms =>
{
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

const formatDependencyCall = (params: {
  call: ProgramCall;
  packageName: PackageName;
  programName: ProgramName;
}): string =>
{
  const words = [
    '--package',
    formatPackageDisplayName(params.packageName),
    params.programName,
    ...params.call.programArguments,
  ];

  return buildNamedRunCommand(params.call.variant, words).text;
};

const buildSeveralDependenciesError = (call: ProgramCall, found: DependencyProgram[]): BellError =>
{
  const packageTexts = found.map(({ dependency }) =>
  {
    return formatPackageVersionDisplayName(dependency.name, dependency.version);
  });
  const callTexts = found.map(({ dependency, programName }) =>
  {
    return `\`${formatDependencyCall({ call: call, packageName: dependency.name, programName: programName })}\``;
  });

  return {
    code: 'invalid-request',
    message: `Several dependencies of the project have a program "${call.wantedName}": ${packageTexts.join(', ')}.`,
    fix: `Name the package it comes from: ${callTexts.join(' or ')}.`,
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

const buildNoDependencyError = (wantedName: PackageName, dependencies: DependencyPrograms[]): BellError =>
{
  const wantedText = formatPackageDisplayName(wantedName);
  const addText = `run \`bell add ${wantedText}\` first`;

  if (dependencies.length === 0)
  {
    return {
      code: 'program-not-found',
      message: `${wantedText} is no direct dependency of the project, which has none.`,
      fix: `To run a program of ${wantedText}, ${addText}.`,
    };
  }

  const namesText = formatPackageDisplayNames(dependencies.map((dependency) => dependency.name));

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
    // The package as a person typed it.
    packageText: string;
    dependencies: DependencyPrograms[];
  },
): BellResult<DependencyProgramChoice> =>
{
  const packageName = parsePackageNameArgument([params.packageText], commandCatalogue.run.usage);

  if (!packageName.success)
  {
    return packageName;
  }

  const dependency = params.dependencies.find((entry) => entry.name === packageName.value);

  if (dependency === undefined)
  {
    return { success: false, error: buildNoDependencyError(packageName.value, params.dependencies) };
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
    formatCall: (name) => formatDependencyCall({ call: params, packageName: dependency.name, programName: name }),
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
