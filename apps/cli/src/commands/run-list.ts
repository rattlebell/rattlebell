import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { PackageEntries, ProofCrate } from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { Project } from '../lib/project.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { BuildCommand } from '../resolve/build-command.ts';
import type { DependencyPrograms } from '../resolve/run-choice.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  listPackageNames,
  listSortedPackageNames,
} from '@rattlebell/contract/names';
import { dependencyRules } from '@rattlebell/proof-system/package/rules';
import { listPackageProgramNames } from '@rattlebell/proof-system/proof-project';

import { loadCratePrograms, loadFolderInternalCrates, loadFolderPrograms } from '../lib/installed-packages.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildAside, buildNote } from '../output/blocks.ts';
import {
  buildDependencyPrograms,
  buildNoDependencyError,
  findCrateNameError,
  listDirectDependencyCrates,
} from '../resolve/dependency-programs.ts';
import {
  buildDependencySourcesTexts,
  buildProjectSourcesTexts,
  findFolderFaultsError,
} from '../toolchain/project-build.ts';
import { loadInstalledRunProject } from '../toolchain/project-run.ts';

export type RunListing = {
  kind: 'list';
  source: 'project' | 'dependency';
  package: PackageName;
  version: Version;
  scripts: string[];
  programs: ProgramName[];
  // Which packages a project call with --list --package can ask for.
  dependencies: PackageName[];
  exitStatus: 0;
};

type ProjectPrograms = {
  programNames: ProgramName[];
  // Those whose faults can be why a program is missing, such as crates/ where a program stands in it by mistake.
  folders: PackageEntries<unknown>[];
};

// A run by name and a list must agree, also where the root file gives a program its name.
export const loadProjectPrograms = async (project: Project): Promise<BellResult<ProjectPrograms>> =>
{
  const { manifest, folderPath } = project;
  const internalCrates = await loadFolderInternalCrates(folderPath, manifest.name);

  if (!internalCrates.success)
  {
    return internalCrates;
  }

  const programs = await loadFolderPrograms({
    folderPath: folderPath,
    packageName: manifest.name,
    rootFilePath: manifest.root,
  });

  if (!programs.success)
  {
    return programs;
  }

  const programNames = listPackageProgramNames({
    packageName: manifest.name,
    rootFilePath: manifest.root,
    programs: programs.value,
  });

  return { success: true, value: { programNames: programNames, folders: [internalCrates.value, programs.value] } };
};

export const loadRunCrates = async (
  project: Project,
  commandText: BuildCommand['text'],
): Promise<BellResult<ProofCrate[]>> =>
{
  if (listPackageNames(getDirectDependencies(project.manifest)).length === 0)
  {
    return { success: true, value: [] };
  }

  const runProject = await loadInstalledRunProject(project.folderPath, commandText);

  if (!runProject.success)
  {
    return runProject;
  }

  // A package picked by name has to be the one the lockfile holds.
  const nameError = findCrateNameError({ installed: runProject.value.installed, rerunCommandLine: commandText });

  return nameError === null
    ? { success: true, value: listDirectDependencyCrates(runProject.value.proofProject) }
    : { success: false, error: nameError };
};

export const loadDependencyPrograms = async (crate: ProofCrate): Promise<BellResult<DependencyPrograms>> =>
{
  const programs = await loadCratePrograms(crate, dependencyRules);

  return programs.success
    ? { success: true, value: buildDependencyPrograms(crate, programs.value) }
    : programs;
};

const listDependencyCommands = async (
  project: Project,
  name: PackageName,
  context: CommandContext,
): Promise<BellResult<RunListing>> =>
{
  const commandText: BuildCommand['text'] = `bell run --list --package ${formatPackageDisplayName(name)}`;
  const crates = await loadRunCrates(project, commandText);

  if (!crates.success)
  {
    return crates;
  }

  const crate = crates.value.find((candidate) => candidate.name === name);

  if (crate === undefined)
  {
    return {
      success: false,
      error: buildNoDependencyError({
        packageName: name,
        call: { registry: findRegistryOption(context) },
        dependencies: crates.value,
      }),
    };
  }

  const loaded = await loadDependencyPrograms(crate);

  if (!loaded.success)
  {
    return loaded;
  }

  const { programs, version } = loaded.value;
  const faultsError = findFolderFaultsError({
    ...buildDependencySourcesTexts({ name: name, version: version, commandText: commandText }),
    packageName: name,
    folders: [programs],
  });

  if (faultsError !== null)
  {
    return { success: false, error: faultsError };
  }

  return {
    success: true,
    value: {
      kind: 'list',
      source: 'dependency',
      package: name,
      version: version,
      scripts: [],
      programs: programs.found.map((entry) => entry.name).toSorted(compareCodeUnits),
      dependencies: [],
      exitStatus: 0,
    },
  };
};

export const listRunCommands: Command<'run', RunListing>['run'] = async (input, context) =>
{
  const { bin, release, target, compiler, package: packageText } = input.options;

  if (
    bin !== null || release || target !== null || compiler !== null || input.positionals.length > 0
    || input.programArguments.length > 0
  )
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: 'A list starts nothing, so --list takes no build option, --bin, name or argument.',
        fix: 'Run `bell run --list` for the project, or `bell run --list --package <package>` for a direct dependency.',
      },
    };
  }

  const dependency = packageText === null ? null : parsePackageNameArgument([packageText], commandCatalogue.run.usage);

  if (dependency !== null && !dependency.success)
  {
    return dependency;
  }

  const project = await loadProject(context.cwd);

  if (!project.success)
  {
    return project;
  }

  if (dependency !== null)
  {
    return listDependencyCommands(project.value, dependency.value, context);
  }

  const loaded = await loadProjectPrograms(project.value);

  if (!loaded.success)
  {
    return loaded;
  }

  const { manifest } = project.value;
  const { folders, programNames } = loaded.value;
  const faultsError = findFolderFaultsError({
    ...buildProjectSourcesTexts('bell run --list'),
    packageName: manifest.name,
    folders: folders,
  });

  if (faultsError !== null)
  {
    return { success: false, error: faultsError };
  }

  return {
    success: true,
    value: {
      kind: 'list',
      source: 'project',
      package: manifest.name,
      version: manifest.version,
      scripts: Object.keys(manifest.scripts).toSorted(compareCodeUnits),
      programs: programNames.toSorted(compareCodeUnits),
      dependencies: listSortedPackageNames(getDirectDependencies(manifest)),
      exitStatus: 0,
    },
  };
};

export const listRunBlocks = (result: RunListing): Block[] =>
{
  const packageText = formatPackageDisplayName(result.package);
  const programCall = result.source === 'project' ? 'run --bin' : `run --package ${packageText}`;
  const row = (label: string, words: string): RichText[] => [buildAside(label), [{ role: 'command', words: words }]];
  const rows = [
    ...result.scripts.map((name) => row('Script', `run ${name}`)),
    ...result.programs.map((name) => row('Program', `${programCall} ${name}`)),
    ...result.dependencies.map((name) => row('Dependency', `run --list --package ${formatPackageDisplayName(name)}`)),
  ];
  const blocks: Block[] = [buildNote(formatPackageVersionDisplayName(result.package, result.version))];

  if (result.scripts.length + result.programs.length === 0)
  {
    blocks.push(
      buildNote(
        result.source === 'project' ? 'No scripts or programs in the project' : 'No programs in this dependency',
      ),
    );
  }

  if (rows.length > 0)
  {
    blocks.push({ kind: 'table', header: null, rows: rows });
  }

  return blocks;
};
