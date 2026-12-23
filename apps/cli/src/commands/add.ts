import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { DependencyListName, Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';
import type { ToolchainIdentity } from '@rattlebell/contract/toolchains';
import type { Range, Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { MANIFEST_FILE_NAME, removeManifestDependencies } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildExactRange, rangeSchema, versionSchema } from '@rattlebell/contract/versions';

import type { Command, CommandContext } from '../command.ts';
import type { DependencyArgument, PackageVersionArgument } from '../lib/package-arguments.ts';
import type { Project } from '../lib/project.ts';
import type { InstallResult } from './install.ts';

import { parseDependencyArguments, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { loadManifest, loadProject } from '../lib/project.ts';
import {
  findRefusedPlatformCheck,
  findShownRefusal,
  formatFailedProof,
  formatFailedProofAddCommand,
} from '../resolve/failed-proof.ts';
import { getProjectToolchain } from '../toolchain/host.ts';
import { formatInstallSummary, installChangedManifest } from './install.ts';
import { buildChangedProjectError, buildUnconfirmedStepError } from './unconfirmed-step.ts';

const FAILED_PROOF_USAGE = 'bell add <name>@<exact version> --allow-failed-proof';

type AddedDependency = {
  name: PackageName;
  range: Range;
  // The list of the manifest it stands in now.
  list: DependencyListName;
  // Whether that list is unsafeDependencies, for the scripts that read no list.
  isUnsafe: boolean;
};

export type AddResult = {
  added: AddedDependency[];
  install: InstallResult;
};

// What a dependency without a typed range resolves against, before its picked version settles it.
const anyVersionRange = rangeSchema.parse('*');

const buildAddedDependency = (params: {
  name: PackageName;
  range: Range;
  list: DependencyListName;
}): AddedDependency =>
{
  return {
    name: params.name,
    range: params.range,
    list: params.list,
    isUnsafe: params.list === 'unsafeDependencies',
  };
};

const toRangeEntries = (dependencies: AddedDependency[]): Record<PackageName, Range> =>
{
  return Object.fromEntries(dependencies.map((dependency): [PackageName, Range] =>
  {
    return [dependency.name, dependency.range];
  }));
};

// Each range is an exact one, whose text is its version.
const toVersionEntries = (dependencies: AddedDependency[]): Record<PackageName, Version> =>
{
  return Object.fromEntries(dependencies.map((dependency): [PackageName, Version] =>
  {
    return [dependency.name, versionSchema.parse(dependency.range)];
  }));
};

// A name stands in one of the lists only, so an added dependency leaves the list it stood in.
const setManifestDependencies = (params: {
  manifest: Manifest;
  list: DependencyListName;
  dependencies: AddedDependency[];
}): Manifest =>
{
  const cleared = removeManifestDependencies(params.manifest, params.dependencies.map((dependency) => dependency.name));

  switch (params.list)
  {
    case 'dependencies':
      return { ...cleared, dependencies: { ...cleared.dependencies, ...toRangeEntries(params.dependencies) } };
    case 'unsafeDependencies':
      return {
        ...cleared,
        unsafeDependencies: { ...cleared.unsafeDependencies, ...toRangeEntries(params.dependencies) },
      };
    case 'failedProofDependencies':
      return {
        ...cleared,
        failedProofDependencies: { ...cleared.failedProofDependencies, ...toVersionEntries(params.dependencies) },
      };
  }
};

const buildDraftDependencies = (
  dependencyArguments: DependencyArgument[],
  list: DependencyListName,
): AddedDependency[] =>
{
  return dependencyArguments.map((argument) =>
  {
    return buildAddedDependency({ name: argument.name, range: argument.range ?? anyVersionRange, list: list });
  });
};

// A dependency without a typed range takes the caret range of the version the resolution picked for it.
const buildSettledDependencies = (params: {
  dependencyArguments: DependencyArgument[];
  packages: Lockfile['packages'];
  list: DependencyListName;
}): AddedDependency[] =>
{
  return params.dependencyArguments.map((argument) =>
  {
    if (argument.range !== null)
    {
      return buildAddedDependency({ name: argument.name, range: argument.range, list: params.list });
    }

    const entry = params.packages[argument.name];

    if (entry?.source !== 'registry')
    {
      throw new Error(`The resolution locks no registry version of the added dependency ${argument.name}.`);
    }

    return buildAddedDependency({
      name: argument.name,
      range: rangeSchema.parse(`^${entry.version}`),
      list: params.list,
    });
  });
};

const installAddedDependencies = async (params: {
  context: CommandContext;
  project: Project;
  dependencyArguments: DependencyArgument[];
  list: DependencyListName;
}): Promise<BellResult<AddResult>> =>
{
  const draftManifest = setManifestDependencies({
    manifest: params.project.manifest,
    list: params.list,
    dependencies: buildDraftDependencies(params.dependencyArguments, params.list),
  });

  const installed = await installChangedManifest({
    context: params.context,
    project: params.project,
    draftManifest: draftManifest,
    settleManifest: (resolution) =>
    {
      return setManifestDependencies({
        manifest: draftManifest,
        list: params.list,
        dependencies: buildSettledDependencies({
          dependencyArguments: params.dependencyArguments,
          packages: resolution.packages,
          list: params.list,
        }),
      });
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
        dependencyArguments: params.dependencyArguments,
        packages: installed.value.packages,
        list: params.list,
      }),
      install: installed.value,
    },
  };
};

const buildBothFlagsError = (): BellError =>
{
  return {
    code: 'invalid-request',
    message: 'bell add takes --unsafe or --allow-failed-proof, not both.',
    fix:
      `Use --unsafe for packages the platform has not accepted, which never takes a version it refused, or \`${FAILED_PROOF_USAGE}\` for one version it refused.`,
  };
};

type ShownFailure = {
  refusal: PlatformCheckRefusal;
  // The toolchain of the check that refused the version.
  check: ToolchainIdentity;
};

const loadShownFailure = async (params: {
  context: CommandContext;
  argument: PackageVersionArgument;
  toolchain: ToolchainIdentity | null;
}): Promise<BellResult<ShownFailure>> =>
{
  const packages = params.context.registry.packages;
  const document = await packages.getIndexDocument({ name: params.argument.name });

  if (!document.success)
  {
    return document;
  }

  const check = findRefusedPlatformCheck({
    argument: params.argument,
    document: document.value,
    toolchain: params.toolchain,
  });

  if (!check.success)
  {
    return check;
  }

  const run = await packages.getPlatformCheck({
    name: params.argument.name,
    version: params.argument.version,
    rattle: check.value.rattle,
    target: check.value.target,
  });

  if (!run.success)
  {
    const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);

    return {
      success: false,
      error: {
        ...run.error,
        message:
          `The platform refused ${versionText}, but the check that says what failed did not load: ${run.error.message}`,
      },
    };
  }

  const refusal = findShownRefusal(params.argument, run.value);

  if (!refusal.success)
  {
    return refusal;
  }

  return { success: true, value: { refusal: refusal.value, check: check.value } };
};

// Shows what failed and takes the typed name of the package alone as a yes. There is no way around the question.
const confirmFailedProof = async (params: {
  context: CommandContext;
  argument: PackageVersionArgument;
  failureText: string;
}): Promise<BellResult<null>> =>
{
  const displayName = formatPackageDisplayName(params.argument.name);
  const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);
  const step = `the entry of ${versionText} in failedProofDependencies`;
  const confirmation = `Run \`${
    formatFailedProofAddCommand(params.argument)
  }\` at a terminal and answer the question with ${displayName}.`;

  if (params.context.askPerson === null)
  {
    const unconfirmed = buildUnconfirmedStepError({
      step: step,
      cause: 'the command runs without a person at a terminal',
      confirmation: confirmation,
    });

    return {
      success: false,
      error: { ...unconfirmed, message: `${params.failureText} ${unconfirmed.message}` },
    };
  }

  params.context.report({ kind: 'notice', text: params.failureText });

  const answer = await params.context.askPerson(
    `To build with ${versionText} although its proof failed, type the name of the package, ${displayName}:`,
  );

  if (answer.trim() !== displayName)
  {
    return {
      success: false,
      error: buildUnconfirmedStepError({
        step: step,
        cause: `the answer was not ${displayName}`,
        confirmation: confirmation,
      }),
    };
  }

  return { success: true, value: null };
};

const addFailedProofDependency = async (
  positionals: string[],
  context: CommandContext,
): Promise<BellResult<AddResult>> =>
{
  const argument = parsePackageVersionArgument(positionals, FAILED_PROOF_USAGE);

  if (!argument.success)
  {
    return argument;
  }

  const project = await loadProject(context.cwd);

  if (!project.success)
  {
    return project;
  }

  const toolchain = getProjectToolchain(project.value.manifest);
  const failure = await loadShownFailure({ context: context, argument: argument.value, toolchain: toolchain });

  if (!failure.success)
  {
    return failure;
  }

  const confirmed = await confirmFailedProof({
    context: context,
    argument: argument.value,
    failureText: formatFailedProof({
      argument: argument.value,
      refusal: failure.value.refusal,
      check: failure.value.check,
      toolchain: toolchain,
    }),
  });

  if (!confirmed.success)
  {
    return confirmed;
  }

  // The question can wait for minutes, so an edit made meanwhile stays.
  const manifest = await loadManifest(project.value.folderPath);

  if (!manifest.success)
  {
    return manifest;
  }

  if (manifest.value.rattle !== project.value.manifest.rattle)
  {
    return {
      success: false,
      error: buildChangedProjectError({
        shown: 'The proof that failed',
        change: `${MANIFEST_FILE_NAME} holds another pin`,
        fix: `Run \`${formatFailedProofAddCommand(argument.value)}\` again and answer its question anew.`,
      }),
    };
  }

  return installAddedDependencies({
    context: context,
    project: { folderPath: project.value.folderPath, manifest: manifest.value },
    dependencyArguments: [{ name: argument.value.name, range: buildExactRange(argument.value.version) }],
    list: 'failedProofDependencies',
  });
};

export const addCommand: Command<'add', AddResult> = {
  run: async (input, context) =>
  {
    if (input.options['allow-failed-proof'])
    {
      return input.options.unsafe
        ? { success: false, error: buildBothFlagsError() }
        : addFailedProofDependency(input.positionals, context);
    }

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

    return installAddedDependencies({
      context: context,
      project: project.value,
      dependencyArguments: dependencyArguments.value,
      list: input.options.unsafe ? 'unsafeDependencies' : 'dependencies',
    });
  },
  text: (result) =>
  {
    const addedLines = result.added.map((dependency) =>
    {
      const dependencyText = `${formatPackageDisplayName(dependency.name)} ${dependency.range}`;

      return dependency.list === 'dependencies'
        ? `Added ${dependencyText}.`
        : `Added ${dependencyText} to ${dependency.list}.`;
    });

    return [...addedLines, formatInstallSummary(result.install)].join('\n');
  },
};
