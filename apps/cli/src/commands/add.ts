import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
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
};

export type AddResult = {
  added: AddedDependency[];
  install: InstallResult;
};

// What a dependency without a typed range resolves against, before its picked version settles it.
const anyVersionRange = rangeSchema.parse('*');

const setManifestDependencies = (manifest: Manifest, dependencies: AddedDependency[]): Manifest =>
{
  const entries = dependencies.map((dependency): [PackageName, Range] =>
  {
    return [dependency.name, dependency.range];
  });

  return { ...manifest, dependencies: { ...manifest.dependencies, ...Object.fromEntries(entries) } };
};

const buildDraftDependencies = (dependencyArguments: DependencyArgument[]): AddedDependency[] =>
{
  return dependencyArguments.map((argument) =>
  {
    return { name: argument.name, range: argument.range ?? anyVersionRange };
  });
};

// A dependency without a typed range takes the caret range of the version the resolution picked for it.
const buildSettledDependencies = (
  dependencyArguments: DependencyArgument[],
  packages: Lockfile['packages'],
): AddedDependency[] =>
{
  return dependencyArguments.map((argument) =>
  {
    if (argument.range !== null)
    {
      return { name: argument.name, range: argument.range };
    }

    const entry = packages[argument.name];

    if (entry?.source !== 'registry')
    {
      throw new Error(`The resolution locks no registry version of the added dependency ${argument.name}.`);
    }

    return { name: argument.name, range: rangeSchema.parse(`^${entry.version}`) };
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
      buildDraftDependencies(dependencyArguments.value),
    );

    const installed = await installChangedManifest({
      context: context,
      project: project.value,
      draftManifest: draftManifest,
      settleManifest: (resolution) =>
      {
        return setManifestDependencies(
          draftManifest,
          buildSettledDependencies(dependencyArguments.value, resolution.packages),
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
        added: buildSettledDependencies(dependencyArguments.value, installed.value.packages),
        install: installed.value,
      },
    };
  },
  text: (result) =>
  {
    const addedLines = result.added.map((dependency) =>
    {
      return `Added ${formatPackageDisplayName(dependency.name)} ${dependency.range}.`;
    });

    return [...addedLines, formatInstallSummary(result.install)].join('\n');
  },
};
