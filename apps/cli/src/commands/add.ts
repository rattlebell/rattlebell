import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { DependencyListName, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { MANIFEST_FILE_NAME, removeManifestDependencies } from '@rattlebell/contract/manifest';
import {
  findPackageEntry,
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
} from '@rattlebell/contract/names';
import { buildExactRange, rangeSchema } from '@rattlebell/contract/versions';

import type { Command, CommandContext } from '../command.ts';
import type { DependencyArgument, PackageVersionArgument } from '../lib/package-arguments.ts';
import type { StatusRow } from '../output/blocks.ts';
import type { InstallResult } from './install.ts';

import { formatWaivingListNote, isUnsafeList } from '../lib/dependency-lists.ts';
import { formatLockedPackage } from '../lib/locked-packages.ts';
import { parseDependencyArguments, parsePackageVersionArgument } from '../lib/package-arguments.ts';
import { loadNearestProjectFiles } from '../lib/project-files.ts';
import { loadProject } from '../lib/project.ts';
import { buildStatus, buildStatusRow } from '../output/blocks.ts';
import { formatLockfileState, listInstallBlocks } from '../output/install-report.ts';
import {
  findRefusedCheck,
  findShownRefusal,
  formatAllowFailedProofCommand,
  formatFailedProof,
} from '../resolve/failed-proof.ts';
import { installProject } from './install.ts';
import { buildRunToolchainLoader, loadProjectToolchainEntry } from './toolchain-entry.ts';
import { buildChangedProjectError, buildUnconfirmedStepError, formatUnconfirmingAnswer } from './unconfirmed-step.ts';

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
const setManifestDependencies = (manifest: ProjectManifest, addition: ManifestAddition): ProjectManifest =>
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
  packages: LockfileFormat2['packages'],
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

// What failed, as the text the question stands under, each unproved goal on a line of its own.
const loadFailureText = async (params: {
  context: CommandContext;
  argument: PackageVersionArgument;
  compiler: CompilerIdentity | null;
}): Promise<BellResult<string>> =>
{
  const packages = params.context.registry.packages;
  const document = await packages.getPackageDocument({ name: params.argument.name });

  if (!document.success)
  {
    return document;
  }

  const check = findRefusedCheck({
    argument: params.argument,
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

  const answer = findShownRefusal(params.argument, run.value);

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
}): Promise<BellResult<null>> =>
{
  const displayName = formatPackageDisplayName(params.argument.name);
  const versionText = formatPackageVersionDisplayName(params.argument.name, params.argument.version);
  const step = `the entry of ${versionText} in failedProofDependencies`;
  const command = formatAllowFailedProofCommand(params.argument);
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
      error: { ...unconfirmed, message: `${params.failureText}\n${unconfirmed.message}` },
    };
  }

  const [failureTitle = '', ...failureLines] = params.failureText.split('\n');
  const answer = await params.context.askPerson({
    blocks: [buildStatus({ state: 'attention', title: failureTitle, lines: failureLines })],
    question: `To build with ${versionText} although its proof failed, type its name, \`${displayName}\`:`,
  });

  if (answer === null || answer.trim() !== displayName)
  {
    return {
      success: false,
      error: buildUnconfirmedStepError({
        step: step,
        cause: formatUnconfirmingAnswer(answer, displayName),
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

  const files = await loadNearestProjectFiles(context.cwd);

  if (!files.success)
  {
    return files;
  }

  const { project, lockfile } = files.value;
  const toolchain = await loadProjectToolchainEntry({
    manifest: project.manifest,
    lockfile: lockfile,
    loadToolchains: buildRunToolchainLoader(context),
  });

  if (!toolchain.success)
  {
    return toolchain;
  }

  const failureText = await loadFailureText({
    context: context,
    argument: argument.value,
    compiler: toolchain.value?.compiler ?? null,
  });

  if (!failureText.success)
  {
    return failureText;
  }

  const confirmed = await confirmFailedProof({
    context: context,
    argument: argument.value,
    failureText: failureText.value,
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
    projectFolderPath: project.folderPath,
    buildDraft: (manifest) => setManifestDependencies(manifest, addition),
    planInstall: async (inputs, resolveInstall) =>
    {
      // The yes covers the failure that was shown, and that one belongs to the pin of its time.
      if (inputs.draft.rattle !== project.manifest.rattle)
      {
        const command = formatAllowFailedProofCommand(argument.value);

        return {
          success: false,
          error: buildChangedProjectError({
            shown: 'The proof that failed',
            change: `${MANIFEST_FILE_NAME} holds another pin`,
            fix: `Run \`${command}\` again and answer its question anew.`,
          }),
        };
      }

      return resolveInstall(new Set());
    },
  });

  return installed.success
    ? { success: true, value: buildAddResult(addition, installed.value.result) }
    : installed;
};

const buildAddedRow = (dependency: AddedDependency, packages: LockfileFormat2['packages']): StatusRow =>
{
  const locked = findPackageEntry(packages, dependency.name);
  const lockedText = locked === null ? '' : `, locked at ${formatLockedPackage(locked)}`;

  return buildStatusRow({
    state: 'done',
    title: `Added ${formatPackageDisplayName(dependency.name)}`,
    detail: `${dependency.range}${lockedText}${formatWaivingListNote(dependency.list)}`,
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

    const list = input.options.unsafe ? 'unsafeDependencies' : 'dependencies';
    const buildSettledAddition = (packages: LockfileFormat2['packages']): ManifestAddition =>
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
      planInstall: async (_, resolveInstall) =>
      {
        const plan = await resolveInstall(new Set());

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
  blocks: (result, reader) =>
  {
    const addedRows = result.added.map((dependency) => buildAddedRow(dependency, result.install.packages));

    return [
      { kind: 'status', rows: addedRows, body: [] },
      ...listInstallBlocks({
        result: result.install,
        reader: reader,
        firstRows: [],
        lockfileState: formatLockfileState(result.install.lockfileChanged),
      }),
    ];
  },
};
