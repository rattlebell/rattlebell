import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { DependencyListName, Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheckRefusal } from '@rattlebell/contract/platform-checks';
import type { ToolchainIdentity } from '@rattlebell/contract/toolchains';
import type { Range, Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { MANIFEST_FILE_NAME, removeManifestDependencies } from '@rattlebell/contract/manifest';
import {
  findPackageEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
} from '@rattlebell/contract/names';
import { buildExactRange, rangeSchema } from '@rattlebell/contract/versions';

import type { Command, CommandContext } from '../command.ts';
import type { DependencyArgument, PackageVersionArgument } from '../lib/package-arguments.ts';
import type { InstallResult } from './install.ts';

import { formatAddCommand, isUnsafeList } from '../lib/dependency-lists.ts';
import { parseDependencyArguments, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { findRefusedPlatformCheck, findShownRefusal, formatFailedProof } from '../resolve/failed-proof.ts';
import { getProjectToolchain } from '../toolchain/host.ts';
import { formatInstallSummary, installProject, planResolvedInstall } from './install.ts';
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

type RangeEntry = [name: PackageName, range: Range];

type ManifestAdditionRanges = {
  list: 'dependencies' | 'unsafeDependencies';
  entries: RangeEntry[];
};

type ManifestAdditionFailedProofs = {
  list: 'failedProofDependencies';
  entries: [name: PackageName, version: Version][];
};

// What the command writes into one list of the manifest, each name once.
type ManifestAddition = ManifestAdditionRanges | ManifestAdditionFailedProofs;

// What a dependency without a typed range resolves against, before its picked version settles it.
const anyVersionRange = rangeSchema.parse('*');

// A name stands in one of the lists only, so an added dependency leaves the list it stood in.
const setManifestDependencies = (manifest: Manifest, addition: ManifestAddition): Manifest =>
{
  const cleared = removeManifestDependencies(manifest, addition.entries.map(([name]) => name));

  switch (addition.list)
  {
    case 'dependencies':
      return {
        ...cleared,
        dependencies: { ...cleared.dependencies, ...Object.fromEntries(addition.entries) },
      };
    case 'unsafeDependencies':
      return {
        ...cleared,
        unsafeDependencies: { ...cleared.unsafeDependencies, ...Object.fromEntries(addition.entries) },
      };
    case 'failedProofDependencies':
      return {
        ...cleared,
        failedProofDependencies: { ...cleared.failedProofDependencies, ...Object.fromEntries(addition.entries) },
      };
  }
};

const buildDraftEntries = (dependencyArguments: DependencyArgument[]): RangeEntry[] =>
{
  return dependencyArguments.map((argument) => [argument.name, argument.range ?? anyVersionRange]);
};

// A dependency without a typed range takes the caret range of the version the resolution picked for it.
const buildSettledEntries = (
  dependencyArguments: DependencyArgument[],
  packages: Lockfile['packages'],
): RangeEntry[] =>
{
  return dependencyArguments.map((argument) =>
  {
    if (argument.range !== null)
    {
      return [argument.name, argument.range];
    }

    const entry = findPackageEntry(packages, argument.name);

    if (entry?.source !== 'registry')
    {
      throw new Error(`The resolution locks no registry version of the added dependency ${argument.name}.`);
    }

    return [argument.name, rangeSchema.parse(`^${entry.version}`)];
  });
};

const listRangeEntries = (addition: ManifestAddition): RangeEntry[] =>
{
  switch (addition.list)
  {
    case 'dependencies':
    case 'unsafeDependencies':
      return addition.entries;
    case 'failedProofDependencies':
      return addition.entries.map(([name, version]) => [name, buildExactRange(version)]);
  }
};

const buildAddResult = (addition: ManifestAddition, install: InstallResult): AddResult =>
{
  return {
    added: listRangeEntries(addition).map(([name, range]): AddedDependency =>
    {
      return { name: name, range: range, list: addition.list, isUnsafe: isUnsafeList(addition.list) };
    }),
    install: install,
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
  const command = formatAddCommand({
    name: params.argument.name,
    range: params.argument.version,
    list: 'failedProofDependencies',
  });
  const confirmation = `Run \`${command}\` at a terminal and answer the question with ${displayName}.`;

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

  const addition: ManifestAddition = {
    list: 'failedProofDependencies',
    entries: [[argument.value.name, argument.value.version]],
  };

  const installed = await installProject({
    context: context,
    projectFolderPath: project.value.folderPath,
    buildDraft: (manifest) => setManifestDependencies(manifest, addition),
    planInstall: async (inputs, loadDocument) =>
    {
      // The yes covers the failure that was shown, and that one belongs to the pin of its time.
      if (inputs.draft.rattle !== project.value.manifest.rattle)
      {
        const command = formatAddCommand({
          name: argument.value.name,
          range: argument.value.version,
          list: 'failedProofDependencies',
        });

        return {
          success: false,
          error: buildChangedProjectError({
            shown: 'The proof that failed',
            change: `${MANIFEST_FILE_NAME} holds another pin`,
            fix: `Run \`${command}\` again and answer its question anew.`,
          }),
        };
      }

      return planResolvedInstall({
        context: context,
        loadDocument: loadDocument,
        inputs: inputs,
        released: new Set(),
      });
    },
  });

  return installed.success
    ? { success: true, value: buildAddResult(addition, installed.value.result) }
    : installed;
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

    const list = input.options.unsafe ? 'unsafeDependencies' : 'dependencies';
    const buildSettledAddition = (packages: Lockfile['packages']): ManifestAddition =>
    {
      return { list: list, entries: buildSettledEntries(dependencyArguments.value, packages) };
    };

    const installed = await installProject({
      context: context,
      projectFolderPath: project.value.folderPath,
      buildDraft: (manifest) =>
      {
        return setManifestDependencies(manifest, {
          list: list,
          entries: buildDraftEntries(dependencyArguments.value),
        });
      },
      planInstall: async (inputs, loadDocument) =>
      {
        const plan = await planResolvedInstall({
          context: context,
          loadDocument: loadDocument,
          inputs: inputs,
          released: new Set(),
        });

        if (!plan.success)
        {
          return plan;
        }

        const manifest = setManifestDependencies(
          plan.value.manifest,
          buildSettledAddition(plan.value.lockfile.packages),
        );

        return { success: true, value: { ...plan.value, manifest: manifest } };
      },
    });

    if (!installed.success)
    {
      return installed;
    }

    const { result } = installed.value;

    return { success: true, value: buildAddResult(buildSettledAddition(result.packages), result) };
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
