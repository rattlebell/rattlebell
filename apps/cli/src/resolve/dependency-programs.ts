import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { PackagePrograms, ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { DependencyPrograms, RunCallRest } from './run-choice.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import {
  formatPackageDisplayName,
  formatPackageDisplayNames,
  formatPackageVersionDisplayName,
  listSortedPackageEntries,
} from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { getRootCrate, namePackagePrograms } from '@rattlebell/proof-system/proof-project';

import { formatAddCommand } from '../lib/dependency-lists.ts';
import { buildNotInstalledError } from './installed-packages.ts';
import { chooseProgram } from './program-choice.ts';
import { formatDependencyCall, formatKeptArgumentsClause } from './run-choice.ts';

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

// Refuses a crate whose folder bears the name of another package, since a project for the compiler goes by the names in
// the folders and would take the one for the other. Null where the lockfile and each folder agree.
export const findCrateNameError = (params: {
  installed: Pick<InstalledCrates, 'project' | 'crateManifests'>;
  // The command a fix runs after the install.
  rerunCommandLine: string;
}): BellError | null =>
{
  const renamed = listSortedPackageEntries(params.installed.crateManifests).find(([name, manifest]) =>
  {
    return manifest.name !== name;
  });

  if (renamed === undefined)
  {
    return null;
  }

  const [lockedName, manifest] = renamed;

  return buildNotInstalledError({
    message:
      `${LOCKFILE_FILE_NAME} holds the crate ${lockedName}, and the ${MANIFEST_FILE_NAME} in its folder names it ${manifest.name}.`,
    projectFolderPath: params.installed.project.folderPath,
    rerunCommandLine: params.rerunCommandLine,
  });
};

// The crates the root names itself, in the order of their names.
export const listDirectDependencyCrates = (project: ProofProject): ProofCrate[] =>
{
  return getRootCrate(project).dependencyNames.flatMap((name) => project.crates.filter((crate) => crate.name === name));
};

export const nameDependencyPrograms = (
  crate: ProofCrate,
  // As loadFolderPrograms of lib/crate-manifests.ts reads them.
  loadedPrograms: PackagePrograms,
): DependencyPrograms =>
{
  const { programs } = namePackagePrograms({
    manifest: { name: crate.name, root: crate.rootFilePath },
    programs: loadedPrograms,
  });

  return {
    name: crate.name,
    version: crate.version,
    programs: crate.kind === 'library' ? programs : noPackagePrograms,
  };
};

const buildSeveralDependenciesError = (params: ProgramCall & { found: DependencyProgram[]; }): BellError =>
{
  const packageTexts = params.found.map(({ dependency }) =>
  {
    return formatPackageVersionDisplayName(dependency.name, dependency.version);
  });
  const callTexts = params.found.map(({ dependency, programName }) =>
  {
    return `\`${formatDependencyCall({ call: params.call, packageName: dependency.name, programName: programName })}\``;
  });

  return {
    code: 'invalid-request',
    message: `Several dependencies of the project have a program "${params.wantedName}": ${packageTexts.join(', ')}.`,
    fix: `Name the package it comes from: ${callTexts.join(' or ')}${
      formatKeptArgumentsClause(params.call, callTexts.length)
    }.`,
  };
};

// null where no dependency has a program of the name.
export const findDependencyProgram = (
  params: ProgramCall & { dependencies: DependencyPrograms[]; },
): BellResult<DependencyProgram | null> =>
{
  const found = params.dependencies.flatMap((dependency): DependencyProgram[] =>
  {
    const program = dependency.programs.found.find((entry) => entry.name === params.wantedName);

    return program === undefined ? [] : [{ dependency: dependency, programName: program.name }];
  });

  return found.length > 1
    ? { success: false, error: buildSeveralDependenciesError({ ...params, found: found }) }
    : { success: true, value: found[0] ?? null };
};

export const buildNoDependencyError = (params: {
  packageName: PackageName;
  call: Pick<RunCallRest, 'registry'>;
  // Every direct one.
  dependencies: Pick<DependencyPrograms, 'name'>[];
}): BellError =>
{
  const wantedText = formatPackageDisplayName(params.packageName);
  const addCall = formatAddCommand({
    options: {},
    registry: params.call.registry,
    packages: [{ name: params.packageName, range: null }],
    list: 'dependencies',
  });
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
  const names = dependencies.filter((entry) => entry.programs.found.length > 0).map((entry) => entry.name);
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
    // Every direct one.
    dependencies: DependencyPrograms[];
  },
): BellResult<DependencyProgramChoice> =>
{
  const dependency = params.dependencies.find((entry) => entry.name === params.packageName);

  if (dependency === undefined)
  {
    return { success: false, error: buildNoDependencyError(params) };
  }

  const programNames = dependency.programs.found.map((program) => program.name);
  const isMissing = !programNames.some((name) => name === params.wantedName);

  if (isMissing && dependency.programs.faults.length > 0)
  {
    return { success: true, value: { kind: 'faulty', dependency: dependency } };
  }

  const [firstName, ...otherNames] = programNames;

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
    keptArgumentsClause: formatKeptArgumentsClause(params.call, 1),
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
