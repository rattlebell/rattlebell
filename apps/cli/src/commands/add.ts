import { isAbsolute, resolve } from 'node:path';

import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { DependencyListName, ManifestAddition } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';
import type { YoungVersionRule } from '@rattlebell/resolver/version-refusals';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import {
  findDeclaredRange,
  getDirectDependencies,
  MANIFEST_FILE_NAME,
  removeManifestDependencies,
  setManifestDependencies,
} from '@rattlebell/contract/manifest';
import { findOwnEntry, formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { anyVersionRange, buildCaretRange, buildExactRange } from '@rattlebell/contract/versions';
import { buildYoungVersionRule, formatReleaseAgeExclusions } from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext } from '../command.ts';
import type { AddedPackage } from '../lib/dependency-lists.ts';
import type { PackageRangeArgument, PackageVersionArgument } from '../lib/package-arguments.ts';
import type { CallOptions } from '../lib/shell-arguments.ts';
import type { StatusRow } from '../output/blocks.ts';
import type { CapabilityReview } from '../resolve/capabilities/capability-review.ts';
import type { InstallResult, ProjectInstall } from './install.ts';

import { formatAddCommand, formatWaivingListNote, isUnsafeList } from '../lib/dependency-lists.ts';
import { formatLockedPackage } from '../lib/locked-packages.ts';
import { parseDependencyArguments, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { loadNearestProjectFiles } from '../lib/project-files.ts';
import { loadPathManifest, loadProject, toProjectRelativePath } from '../lib/project.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildStatus, buildStatusRow } from '../output/blocks.ts';
import { listCapabilityReviewBlocks } from '../output/capability-blocks.ts';
import { formatLockfileState, listInstallBlocks } from '../output/install-report.ts';
import {
  findRefusedCheck,
  findShownRefusal,
  formatAllowFailedProofCommand,
  formatFailedProof,
} from '../resolve/failed-proof.ts';
import { installReviewedProject } from './install.ts';
import { reviewCapabilities } from './review-capabilities.ts';
import { buildRunToolchainLoader, loadProjectToolchainEntry } from './toolchain-entry.ts';
import { buildChangedProjectError, confirmStep } from './unconfirmed-step.ts';

const FAILED_PROOF_USAGE = 'bell add <name>@<exact version> --allow-failed-proof';

type AddedRegistryDependency = {
  name: PackageName;
  range: Range;
  // The list of the manifest it stands in now.
  list: DependencyListName;
  // Whether that list is unsafeDependencies, for the scripts that read no list.
  isUnsafe: boolean;
};

type AddedDependency = AddedRegistryDependency | {
  name: PackageName;
  path: string;
  // The range the project publishes in place of the path, if it already declared one.
  range: Range | null;
  list: 'dependencies';
  isUnsafe: false;
};

export type AddResult = {
  added: AddedDependency[];
  // The entries of minimumReleaseAgeExclude that --allow-young wrote, empty where nothing it took was too young.
  addedReleaseAgeExclusions: string[];
  install: InstallResult;
  capabilities: CapabilityReview;
};

type RangeEntry = [name: PackageName, range: Range];

// A dependency without a typed range resolves against any version, before its picked one settles the range.
const buildDraftEntries = (dependencyArguments: PackageRangeArgument[]): RangeEntry[] =>
{
  return dependencyArguments.map((argument) => [argument.name, argument.range ?? anyVersionRange]);
};

// A dependency without a typed range takes the caret range of the version the resolution picked for it.
const buildSettledEntries = (
  dependencyArguments: PackageRangeArgument[],
  packages: LockfileFormat2['packages'],
): RangeEntry[] =>
{
  return dependencyArguments.map((argument) =>
  {
    if (argument.range !== null)
    {
      return [argument.name, argument.range];
    }

    const entry = findOwnEntry(packages, argument.name);

    if (entry?.source !== 'registry')
    {
      throw new Error(`The resolution locks no registry version of the added dependency ${argument.name}.`);
    }

    return [argument.name, buildCaretRange(entry.version)];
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

const buildAddResult = (
  addition: ManifestAddition,
  installed: ProjectInstall & { review: CapabilityReview; },
): AddResult =>
{
  const previousExclusions = installed.previous.project.manifest.minimumReleaseAgeExclude;

  return {
    added: listRangeEntries(addition).map(([name, range]): AddedDependency =>
    {
      return { name: name, range: range, list: addition.list, isUnsafe: isUnsafeList(addition.list) };
    }),
    addedReleaseAgeExclusions: installed.plan.manifest.minimumReleaseAgeExclude.filter((exclusion) =>
    {
      return !previousExclusions.includes(exclusion);
    }),
    install: installed.result,
    capabilities: installed.review,
  };
};

// Which young versions the call takes. Only --allow-young lets the packages it names off their locks.
type YoungVersionChoice = {
  released: Set<PackageName>;
  young: YoungVersionRule;
};

const buildYoungVersionChoice = (params: {
  context: CommandContext;
  isYoungTaken: boolean;
  packages: AddedPackage[];
  list: DependencyListName;
}): YoungVersionChoice =>
{
  const takingCommand = formatAddCommand({
    options: { 'allow-young': true },
    registry: findRegistryOption(params.context),
    packages: params.packages,
    list: params.list,
  });

  return {
    released: new Set(params.isYoungTaken ? params.packages.map(({ name }) => name) : []),
    young: buildYoungVersionRule({ isYoungTaken: params.isYoungTaken, takingCallText: `\`${takingCommand}\`` }),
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

// What failed, as the text the question stands under, each unproved goal on a line of its own.
const loadFailureText = async (params: {
  context: CommandContext;
  argument: PackageVersionArgument;
  options: CallOptions;
  compiler: CompilerIdentity | null;
}): Promise<BellResult<string>> =>
{
  const packages = params.context.registry.packages;
  const registry = findRegistryOption(params.context);
  const document = await packages.getPackageDocument({ name: params.argument.name });

  if (!document.success)
  {
    return document;
  }

  const check = findRefusedCheck({
    argument: params.argument,
    options: params.options,
    registry: registry,
    document: document.value,
    compiler: params.compiler,
  });

  if (!check.success)
  {
    return check;
  }

  const run = await packages.getCheckRun({
    name: params.argument.name,
    version: params.argument.version,
    compiler: formatCompilerKey(check.value.compiler),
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

  const answer = findShownRefusal({
    argument: params.argument,
    options: params.options,
    registry: registry,
    run: run.value,
  });

  if (!answer.success)
  {
    return answer;
  }

  return {
    success: true,
    value: formatFailedProof({
      argument: params.argument,
      answer: answer.value,
      checkedCompiler: check.value.compiler,
      compiler: params.compiler,
    }),
  };
};

// Shows what failed and takes the typed name of the package alone as a yes. There is no way around the question.
const confirmFailedProof = async (params: {
  context: CommandContext;
  argument: PackageVersionArgument;
  failureText: string;
  // The call as it was typed.
  command: string;
}): Promise<BellResult<null>> =>
{
  const displayName = formatPackageDisplayName(params.argument.name);
  const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);
  const [failureTitle = '', ...failureLines] = params.failureText.split('\n');

  const confirmed = await confirmStep({
    askPerson: params.context.askPerson,
    question: {
      blocks: [buildStatus({ state: 'attention', title: failureTitle, lines: failureLines })],
      question: `To build with ${versionText} although its proof failed, type its name, \`${displayName}\`:`,
    },
    isConfirming: (answer) => answer.trim() === displayName,
    expectedAnswer: displayName,
    step: `the entry of ${versionText} in failedProofDependencies`,
    confirmation: `Run \`${params.command}\` at a terminal and answer the question with ${displayName}.`,
  });

  // Nobody read the question, so the error says what failed.
  if (!confirmed.success && params.context.askPerson === null)
  {
    return {
      success: false,
      error: { ...confirmed.error, message: `${params.failureText}\n${confirmed.error.message}` },
    };
  }

  return confirmed;
};

const addFailedProofDependency = async (params: {
  positionals: string[];
  isYoungTaken: boolean;
  context: CommandContext;
}): Promise<BellResult<AddResult>> =>
{
  const argument = parsePackageVersionArgument(params.positionals, FAILED_PROOF_USAGE);

  if (!argument.success)
  {
    return argument;
  }

  const options: CallOptions = { 'allow-young': params.isYoungTaken };
  const command = formatAllowFailedProofCommand({
    argument: argument.value,
    options: options,
    registry: findRegistryOption(params.context),
  });
  const files = await loadNearestProjectFiles(params.context.cwd);

  if (!files.success)
  {
    return files;
  }

  const { project, lockfile } = files.value;
  const toolchain = await loadProjectToolchainEntry({
    manifest: project.manifest,
    lockfile: lockfile,
    loadToolchains: buildRunToolchainLoader(params.context),
  });

  if (!toolchain.success)
  {
    return toolchain;
  }

  const failureText = await loadFailureText({
    context: params.context,
    argument: argument.value,
    options: options,
    compiler: toolchain.value?.compiler ?? null,
  });

  if (!failureText.success)
  {
    return failureText;
  }

  const confirmed = await confirmFailedProof({
    context: params.context,
    argument: argument.value,
    failureText: failureText.value,
    command: command,
  });

  if (!confirmed.success)
  {
    return confirmed;
  }

  const addition: ManifestAddition = {
    list: 'failedProofDependencies',
    entries: [[argument.value.name, argument.value.version]],
  };
  const { released, young } = buildYoungVersionChoice({
    context: params.context,
    isYoungTaken: params.isYoungTaken,
    packages: [{ name: argument.value.name, range: argument.value.version }],
    list: addition.list,
  });

  const installed = await installReviewedProject({
    context: params.context,
    projectFolderPath: project.folderPath,
    reviewChange: (change) =>
    {
      return reviewCapabilities({ context: params.context, commandText: 'bell add', change: change });
    },
    buildDraft: (manifest) => setManifestDependencies(manifest, addition),
    planInstall: async (inputs, resolveInstall) =>
    {
      // The yes covers the failure that was shown, and that one belongs to the pin of its time.
      if (inputs.draft.rattle !== project.manifest.rattle)
      {
        return {
          success: false,
          error: buildChangedProjectError({
            shown: 'The proof that failed',
            change: `${MANIFEST_FILE_NAME} holds another pin`,
            fix: `Run \`${command}\` again and answer its question anew.`,
          }),
        };
      }

      return resolveInstall({ released: released, young: young });
    },
  });

  return installed.success
    ? { success: true, value: buildAddResult(addition, installed.value) }
    : installed;
};

const addPathDependency = async (context: CommandContext, folder: string): Promise<BellResult<AddResult>> =>
{
  const project = await loadProject(context.cwd);

  if (!project.success)
  {
    return project;
  }

  const projectFolder = project.value.folderPath;
  const target = resolve(context.cwd, folder);
  const path = toProjectRelativePath(projectFolder, target) || '.';

  if (isAbsolute(path))
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The path to ${target} cannot be written relative to ${projectFolder}.`,
        fix: 'Keep both packages on one drive and run `bell add --path <folder>` again.',
      },
    };
  }

  const local = await loadPathManifest(target);

  if (!local.success)
  {
    return local;
  }

  const name = local.value.name;
  const installed = await installReviewedProject({
    context: context,
    projectFolderPath: projectFolder,
    reviewChange: (change) => reviewCapabilities({ context: context, commandText: 'bell add', change: change }),
    buildDraft: (manifest) =>
    {
      // Take the range from the manifest of this preparation, also after a concurrent edit.
      const current = findOwnEntry(getDirectDependencies(manifest), name);
      const version = current === null ? null : findDeclaredRange(current);
      const dependency = version === null ? { path: path } : { path: path, version: version };
      const cleared = removeManifestDependencies(manifest, [name]);

      return { ...cleared, dependencies: { ...cleared.dependencies, [name]: dependency } };
    },
    planInstall: (_, resolveInstall) => resolveInstall({ released: new Set(), young: { kind: 'wait' } }),
  });

  if (!installed.success)
  {
    return installed;
  }

  const dependency = findOwnEntry(installed.value.plan.manifest.dependencies, name);

  if (dependency === null || typeof dependency === 'string')
  {
    throw new Error(`The installation did not keep the path of ${name}.`);
  }

  return {
    success: true,
    value: {
      added: [{ name: name, path: path, list: 'dependencies', range: dependency.version ?? null, isUnsafe: false }],
      addedReleaseAgeExclusions: [],
      install: installed.value.result,
      capabilities: installed.value.review,
    },
  };
};

const buildAddedRow = (dependency: AddedDependency, packages: LockfileFormat2['packages']): StatusRow =>
{
  if ('path' in dependency)
  {
    const range = dependency.range === null ? '' : `, publishing as ${dependency.range}`;

    return buildStatusRow({
      state: 'done',
      title: `Added ${formatPackageDisplayName(dependency.name)}`,
      detail: `from ${dependency.path}${range}`,
    });
  }

  const locked = findOwnEntry(packages, dependency.name);
  const lockedText = locked === null ? '' : `, locked at ${formatLockedPackage(locked)}`;

  return buildStatusRow({
    state: 'done',
    title: `Added ${formatPackageDisplayName(dependency.name)}`,
    detail: `${dependency.range}${lockedText}${formatWaivingListNote(dependency.list)}`,
  });
};

const listReleaseAgeRows = (addedExclusions: string[]): StatusRow[] =>
{
  return addedExclusions.length === 0
    ? []
    : [buildStatusRow({
      state: 'done',
      title: 'Release age',
      detail: `added ${formatReleaseAgeExclusions(addedExclusions)}`,
    })];
};

export const addCommand: Command<'add', AddResult> = {
  run: async (input, context) =>
  {
    const isYoungTaken = input.options['allow-young'];

    if (input.options.path !== null)
    {
      if (
        input.options.path === '' || input.positionals.length > 0 || isYoungTaken || input.options.unsafe
        || input.options['allow-failed-proof']
      )
      {
        return {
          success: false,
          error: {
            code: 'invalid-request',
            message: 'A path dependency takes one folder and no registry package or waiver.',
            fix: 'Run `bell add --path <folder>` on its own. Add packages of the registry in a separate call.',
          },
        };
      }

      return addPathDependency(context, input.options.path);
    }

    if (input.options['allow-failed-proof'])
    {
      return input.options.unsafe
        ? { success: false, error: buildBothFlagsError() }
        : addFailedProofDependency({ positionals: input.positionals, isYoungTaken: isYoungTaken, context: context });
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
    const buildSettledAddition = (packages: LockfileFormat2['packages']): ManifestAddition =>
    {
      return { list: list, entries: buildSettledEntries(dependencyArguments.value, packages) };
    };
    const { released, young } = buildYoungVersionChoice({
      context: context,
      isYoungTaken: isYoungTaken,
      packages: dependencyArguments.value,
      list: list,
    });

    const installed = await installReviewedProject({
      context: context,
      projectFolderPath: project.value.folderPath,
      reviewChange: (change) => reviewCapabilities({ context: context, commandText: 'bell add', change: change }),
      buildDraft: (manifest) =>
      {
        return setManifestDependencies(manifest, {
          list: list,
          entries: buildDraftEntries(dependencyArguments.value),
        });
      },
      planInstall: async (_, resolveInstall) =>
      {
        const plan = await resolveInstall({ released: released, young: young });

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

    const addition = buildSettledAddition(installed.value.result.packages);

    return { success: true, value: buildAddResult(addition, installed.value) };
  },
  blocks: (result, reader) =>
  {
    const addedRows = result.added.map((dependency) => buildAddedRow(dependency, result.install.packages));

    return [
      { kind: 'status', rows: [...addedRows, ...listReleaseAgeRows(result.addedReleaseAgeExclusions)], body: [] },
      ...listInstallBlocks({
        result: result.install,
        reader: reader,
        firstRows: [],
        lockfileState: formatLockfileState(result.install.lockfileChanged),
      }),
      ...listCapabilityReviewBlocks(result.capabilities),
    ];
  },
};
