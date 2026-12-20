import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { removeManifestDependencies } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { rangeSchema } from '@rattlebell/contract/versions';

import type { Command } from '../command.ts';
import type { DependencyArgument } from '../lib/package-arguments.ts';
import type { InstallResult } from './install.ts';

import { parseDependencyArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { formatInstallSummary, installChangedManifest } from './install.ts';

type AddedDependency = {
  name: PackageName;
  range: Range;
  // It stands in unsafeDependencies, else in dependencies.
  isUnsafe: boolean;
};

export type AddResult = {
  added: AddedDependency[];
  install: InstallResult;
};

// What a dependency without a typed range resolves against, before its picked version settles it.
const anyVersionRange = rangeSchema.parse('*');

const toDependencyEntries = (dependencies: AddedDependency[]): Record<PackageName, Range> =>
{
  return Object.fromEntries(dependencies.map((dependency): [PackageName, Range] =>
  {
    return [dependency.name, dependency.range];
  }));
};

// A name stands in one of the two lists only, so an added dependency leaves the list it stood in.
const setManifestDependencies = (manifest: Manifest, dependencies: AddedDependency[]): Manifest =>
{
  const cleared = removeManifestDependencies(manifest, dependencies.map((dependency) => dependency.name));

  return {
    ...cleared,
    dependencies: {
      ...cleared.dependencies,
      ...toDependencyEntries(dependencies.filter((dependency) => !dependency.isUnsafe)),
    },
    unsafeDependencies: {
      ...cleared.unsafeDependencies,
      ...toDependencyEntries(dependencies.filter((dependency) => dependency.isUnsafe)),
    },
  };
};

const buildDraftDependencies = (dependencyArguments: DependencyArgument[], isUnsafe: boolean): AddedDependency[] =>
{
  return dependencyArguments.map((argument) =>
  {
    return { name: argument.name, range: argument.range ?? anyVersionRange, isUnsafe: isUnsafe };
  });
};

// A dependency without a typed range takes the caret range of the version the resolution picked for it.
const buildSettledDependencies = (params: {
  dependencyArguments: DependencyArgument[];
  packages: Lockfile['packages'];
  isUnsafe: boolean;
}): AddedDependency[] =>
{
  return params.dependencyArguments.map((argument) =>
  {
    if (argument.range !== null)
    {
      return { name: argument.name, range: argument.range, isUnsafe: params.isUnsafe };
    }

    const entry = params.packages[argument.name];

    if (entry?.source !== 'registry')
    {
      throw new Error(`The resolution locks no registry version of the added dependency ${argument.name}.`);
    }

    return { name: argument.name, range: rangeSchema.parse(`^${entry.version}`), isUnsafe: params.isUnsafe };
  });
};

export const addCommand: Command<'add', AddResult> = {
  run: async (input, context) =>
  {
    const dependencyArguments = parseDependencyArguments(input.positionals, commandCatalogue.add.usage);

    if (!dependencyArguments.success)
    {
      return dependencyArguments;
    }

    const project = await loadProject(context.cwd);

    if (!project.success)
    {
      return project;
    }

    const draftManifest = setManifestDependencies(
      project.value.manifest,
      buildDraftDependencies(dependencyArguments.value, input.options.unsafe),
    );

    const installed = await installChangedManifest({
      context: context,
      project: project.value,
      draftManifest: draftManifest,
      settleManifest: (resolution) =>
      {
        return setManifestDependencies(
          draftManifest,
          buildSettledDependencies({
            dependencyArguments: dependencyArguments.value,
            packages: resolution.packages,
            isUnsafe: input.options.unsafe,
          }),
        );
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    return {
      success: true,
      value: {
        added: buildSettledDependencies({
          dependencyArguments: dependencyArguments.value,
          packages: installed.value.packages,
          isUnsafe: input.options.unsafe,
        }),
        install: installed.value,
      },
    };
  },
  text: (result) =>
  {
    const addedLines = result.added.map((dependency) =>
    {
      const dependencyText = `${formatPackageDisplayName(dependency.name)} ${dependency.range}`;

      return dependency.isUnsafe ? `Added ${dependencyText} to unsafeDependencies.` : `Added ${dependencyText}.`;
    });

    return [...addedLines, formatInstallSummary(result.install)].join('\n');
  },
};
