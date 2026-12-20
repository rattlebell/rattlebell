import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import type { CompilerCommandText } from '../toolchain/host.ts';

import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getDirectDependencies } from '@rattlebell/contract/manifest';

// Relative to the folder of the project. It stands here, in pure code, because the plan reads each crate through its
// link and lib/links.ts writes the links.
export const CRATE_LINKS_FOLDER_PATH = '.rattlebell/crates';

export const buildCrateLinkFolderPath = (projectFolderPath: string, crateName: PackageName): string =>
{
  return `${projectFolderPath}/${CRATE_LINKS_FOLDER_PATH}/${crateName}`;
};

export type BuildPlan = {
  // One step that holds every crate of the build, its crate arguments in dependency order.
  steps: { crateName: PackageName; command: string[]; }[];
};

// The library crates of every Rattle build, each after the crates it depends on, as the compiler links them.
const libraryCrates: { name: string; dependencyNames: string[]; }[] = [
  { name: 'core', dependencyNames: [] },
  { name: 'os', dependencyNames: ['core'] },
  { name: 'access', dependencyNames: ['core', 'os'] },
  { name: 'heap', dependencyNames: ['core', 'access', 'os'] },
  { name: 'global', dependencyNames: ['core'] },
  { name: 'alloc', dependencyNames: ['core', 'global'] },
  { name: 'std', dependencyNames: ['core', 'access', 'alloc', 'global', 'heap', 'os'] },
];

// The library crates every crate of the project depends on.
const PROJECT_CRATE_LIBRARY_DEPENDENCY_NAMES = ['core', 'std'];

type CrateArgument = {
  crateName: string;
  rootFilePath: string;
  dependencyNames: string[];
};

export const buildCompilerPath = (rattleHome: string): string =>
{
  return `${rattleHome}/${TOOLCHAIN_COMPILER_PATH}`;
};

// The keys of a record of crates, such as the packages of a lockfile, in an order alike on every machine.
export const getSortedPackageNames = (record: Record<PackageName, unknown>): PackageName[] =>
{
  // The schema that parsed the record checked each key as a package name; Object.keys widens them to string.
  const names = Object.keys(record) as PackageName[];

  return names.toSorted(compareCodeUnits);
};

const buildNotInstalledError = (params: {
  missingName: PackageName;
  dependentName: PackageName;
  commandText: CompilerCommandText;
}): BellError =>
{
  return {
    code: 'not-installed',
    message: `The crate ${params.dependentName} depends on ${params.missingName}, which rattlebell.lock does not hold.`,
    fix: `Run \`bell install\` in the folder of the project, then run \`${params.commandText}\` again.`,
  };
};

const buildCycleError = (params: {
  cycleNames: PackageName[];
  commandText: CompilerCommandText;
}): BellError =>
{
  return {
    code: 'resolution-conflict',
    message: `The crates depend on each other in a cycle: ${params.cycleNames.join(' → ')}.`,
    fix:
      `Remove one dependency of that cycle from the rattlebell.json that declares it, then run \`bell install\` and \`${params.commandText}\`.`,
  };
};

const buildRootDependentError = (params: {
  dependentName: PackageName;
  rootName: PackageName;
  commandText: CompilerCommandText;
}): BellError =>
{
  return {
    code: 'resolution-conflict',
    message:
      `The crate ${params.dependentName} depends on the root crate ${params.rootName}: ${params.dependentName} → ${params.rootName}.`,
    fix:
      `Remove the dependency on ${params.rootName} from the rattlebell.json of ${params.dependentName}, then run \`bell install\` and \`${params.commandText}\`.`,
  };
};

export type ProjectCrate = {
  name: PackageName;
  // In name order.
  dependencyNames: PackageName[];
  manifest: Manifest;
  // The folder of the project for the root crate, the link of the crate for a locked one.
  folderPath: string;
};

// The crates of the lockfile, each after its dependencies, then the root crate last.
export const orderProjectCrates = (params: {
  lockfile: Lockfile;
  rootManifest: Manifest;
  // The manifest of each crate of the lockfile, by crate name.
  crateManifests: Record<PackageName, Manifest>;
  projectFolderPath: string;
  // The command the fix of an error names to run again.
  commandText: CompilerCommandText;
}): BellResult<ProjectCrate[]> =>
{
  const rootName = params.rootManifest.name;
  const ordered: ProjectCrate[] = [];
  const emitted = new Set<PackageName>();
  const path: PackageName[] = [];

  const buildProjectCrate = (name: PackageName, dependencyNames: PackageName[]): ProjectCrate =>
  {
    if (name === rootName)
    {
      return {
        name: name,
        dependencyNames: dependencyNames,
        manifest: params.rootManifest,
        folderPath: params.projectFolderPath,
      };
    }

    const manifest = params.crateManifests[name];

    if (manifest === undefined)
    {
      throw new Error(`The crate ${name} of rattlebell.lock has no manifest among the crate manifests.`);
    }

    return {
      name: name,
      dependencyNames: dependencyNames,
      manifest: manifest,
      folderPath: buildCrateLinkFolderPath(params.projectFolderPath, name),
    };
  };

  const getDependencyNames = (name: PackageName): PackageName[] | null =>
  {
    if (name === rootName)
    {
      return getSortedPackageNames(getDirectDependencies(params.rootManifest));
    }

    const entry = params.lockfile.packages[name];

    if (entry === undefined)
    {
      return null;
    }

    return entry.dependencies.toSorted(compareCodeUnits);
  };

  const visitCrate = (name: PackageName): BellError | null =>
  {
    if (emitted.has(name))
    {
      return null;
    }

    const pathIndex = path.indexOf(name);

    if (pathIndex !== -1)
    {
      return buildCycleError({ cycleNames: [...path.slice(pathIndex), name], commandText: params.commandText });
    }

    const dependencyNames = getDependencyNames(name);
    const dependentName = path.at(-1);

    if (dependencyNames === null)
    {
      if (dependentName === undefined)
      {
        throw new Error(`The crate ${name} has no entry, though the walk starts only at crates with one.`);
      }

      return buildNotInstalledError({
        missingName: name,
        dependentName: dependentName,
        commandText: params.commandText,
      });
    }

    path.push(name);

    for (const dependencyName of dependencyNames)
    {
      const error = visitCrate(dependencyName);

      if (error !== null)
      {
        return error;
      }

      if (dependencyName === rootName && name !== rootName)
      {
        return buildRootDependentError({ dependentName: name, rootName: rootName, commandText: params.commandText });
      }
    }

    path.pop();
    emitted.add(name);
    ordered.push(buildProjectCrate(name, dependencyNames));

    return null;
  };

  for (const name of [...getSortedPackageNames(params.lockfile.packages), rootName])
  {
    const error = visitCrate(name);

    if (error !== null)
    {
      return { success: false, error: error };
    }
  }

  return { success: true, value: ordered };
};

const formatCrateArgument = (crateArgument: CrateArgument): string =>
{
  return `${crateArgument.crateName}=${[crateArgument.rootFilePath, ...crateArgument.dependencyNames].join(',')}`;
};

// The compiler reads a comma as the end of the root file path.
const findCommaPathError = (crateArguments: CrateArgument[]): BellError | null =>
{
  const crateArgument = crateArguments.find((candidate) =>
  {
    return candidate.rootFilePath.includes(',');
  });

  if (crateArgument === undefined)
  {
    return null;
  }

  return {
    code: 'build-failed',
    message:
      `The root file path ${crateArgument.rootFilePath} of the crate ${crateArgument.crateName} holds a comma, which the compiler reads as the end of the path.`,
    fix:
      `Rename the folder or the root file of the crate ${crateArgument.crateName} so that the path ${crateArgument.rootFilePath} holds no comma, then run \`bell build\` again.`,
  };
};

export const planBuild = (params: {
  lockfile: Lockfile;
  rootManifest: Manifest;
  // The manifest of each crate of the lockfile, by crate name.
  crateManifests: Record<PackageName, Manifest>;
  rattleHome: string;
  projectFolderPath: string;
  // The output file of the root crate.
  outputPath: string;
}): BellResult<BuildPlan> =>
{
  const order = orderProjectCrates({
    lockfile: params.lockfile,
    rootManifest: params.rootManifest,
    crateManifests: params.crateManifests,
    projectFolderPath: params.projectFolderPath,
    commandText: 'bell build',
  });

  if (!order.success)
  {
    return order;
  }

  const rootName = params.rootManifest.name;

  const libraryCrateArguments = libraryCrates.map((libraryCrate): CrateArgument =>
  {
    return {
      crateName: libraryCrate.name,
      rootFilePath: `${params.rattleHome}/library/${libraryCrate.name}/src/lib.rt`,
      dependencyNames: libraryCrate.dependencyNames,
    };
  });

  const projectCrateArguments = order.value.map((crate): CrateArgument =>
  {
    return {
      crateName: crate.name,
      rootFilePath: `${crate.folderPath}/${crate.manifest.root}`,
      dependencyNames: [...PROJECT_CRATE_LIBRARY_DEPENDENCY_NAMES, ...crate.dependencyNames],
    };
  });

  const crateArguments = [...libraryCrateArguments, ...projectCrateArguments];
  const commaPathError = findCommaPathError(crateArguments);

  if (commaPathError !== null)
  {
    return { success: false, error: commaPathError };
  }

  const command = [
    buildCompilerPath(params.rattleHome),
    'build',
    '--unproved',
    '--crate-name',
    rootName,
    '--output',
    params.outputPath,
    '--library-crates',
    libraryCrates.map((libraryCrate) => libraryCrate.name).join(','),
    ...crateArguments.map(formatCrateArgument),
  ];

  return { success: true, value: { steps: [{ crateName: rootName, command: command }] } };
};
