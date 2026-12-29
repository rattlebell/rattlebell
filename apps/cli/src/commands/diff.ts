import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { findNewestResolvableVersion } from '@rattlebell/contract/package-document';

import type { Command } from '../command.ts';
import type { Block, NextStep } from '../output/blocks.ts';
import type { ContractsComparison } from '../resolve/contracts/contract-change.ts';
import type { RaiseTarget, VersionRaise } from '../resolve/contracts/version-raise.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadedContracts, VersionFixes } from '../toolchain/contracts-documents.ts';

import { formatPackageArgument, parseVersionPairArguments } from '../lib/package-arguments.ts';
import { loadProject } from '../lib/project.ts';
import { buildNext, buildNote } from '../output/blocks.ts';
import { getContractChangesExitStatus, listContractChangeBlocks } from '../output/contract-changes.ts';
import { compareContracts } from '../resolve/contracts/compare-contracts.ts';
import { findVersionRaise, isRaiseCertain } from '../resolve/contracts/version-raise.ts';
import { loadProjectContracts, loadVersionContracts } from '../toolchain/contracts-documents.ts';
import { buildRunDocumentLoader } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

const COMMAND_TEXT = 'bell diff';

type ComparedVersion = {
  version: Version;
  // The one that read the version.
  compiler: CompilerIdentity;
  origin: LoadedContracts['origin'];
};

type DiffResultCompared = ContractsComparison & {
  kind: 'compared';
  name: PackageName;
  before: ComparedVersion;
  after: ComparedVersion;
  // Which version the changes of a project ask for; null for two published versions, whose numbers stand.
  versionRaise: VersionRaise | null;
  failsOnWeaker: boolean;
};

// Of a project that is private, or has no version that is published and not yanked.
type DiffResultNoPublishedVersion = {
  kind: 'no-published-version';
  name: PackageName;
  version: Version;
};

export type DiffResult = DiffResultCompared | DiffResultNoPublishedVersion;

type PublishedSide = {
  version: Version;
  // Those that suit who chose the version, the person or bell.
  fixes: VersionFixes;
};

type ComparedPair = {
  kind: 'pair';
  name: PackageName;
  before: PublishedSide;
  // null for the project as it stands.
  after: PublishedSide | null;
};

const formatCheckHint = (name: PackageName): string =>
{
  return `\`bell info ${formatPackageDisplayName(name)}\` shows the check of each`;
};

const buildNamedSide = (name: PackageName, version: Version): PublishedSide =>
{
  const nameText = formatPackageDisplayName(name);

  return {
    version: version,
    fixes: {
      notTaken: `Name another version of ${nameText}, one the platform proved; ${formatCheckHint(name)}.`,
      sourceAtFault: `Run \`${COMMAND_TEXT}\` with another version of ${nameText}`,
    },
  };
};

// The call that names the later version too, where the person named the earlier one alone.
const formatPairCall = (name: PackageName, before: Version): string =>
{
  return `${COMMAND_TEXT} ${formatPackageArgument(name, before)} ${formatPackageDisplayName(name)}@<version>`;
};

const buildNewestLaterSide = (params: { name: PackageName; before: Version; newest: Version; }): PublishedSide =>
{
  const callText = `\`${formatPairCall(params.name, params.before)}\``;

  return {
    version: params.newest,
    fixes: {
      notTaken: `Name the later version too, one the platform proved, as ${callText} does; ${
        formatCheckHint(params.name)
      }.`,
      sourceAtFault: `Name another later version, as ${callText} does`,
    },
  };
};

// No call compares the project with another version than the newest one.
const buildProjectBaseSide = (name: PackageName, newest: Version): PublishedSide =>
{
  const nameText = formatPackageDisplayName(name);
  const callText = `\`${COMMAND_TEXT} ${nameText}@<version> ${nameText}@<version>\``;

  return {
    version: newest,
    fixes: {
      notTaken: `Run \`${COMMAND_TEXT}\` again once the platform accepted ${
        formatPackageVersionDisplayName(name, newest)
      } or a newer version, together with the packages below it; ${
        formatCheckHint(name)
      }. Until then, ${callText} compares two published versions.`,
      sourceAtFault: `Compare two other published versions, as ${callText} does`,
    },
  };
};

const loadNewestVersion = async (loadDocument: LoadDocument, name: PackageName): Promise<BellResult<Version | null>> =>
{
  const document = await loadDocument(name);

  return document.success
    ? { success: true, value: findNewestResolvableVersion(document.value.versions)?.version ?? null }
    : document;
};

const loadPublishedPair = async (
  loadDocument: LoadDocument,
  positionals: [string, ...string[]],
): Promise<BellResult<ComparedPair>> =>
{
  const argument = parseVersionPairArguments(positionals, commandCatalogue.diff.usage);

  if (!argument.success)
  {
    return argument;
  }

  const { name, before, after } = argument.value;
  const beforeSide = buildNamedSide(name, before);

  if (after !== null)
  {
    return {
      success: true,
      value: { kind: 'pair', name: name, before: beforeSide, after: buildNamedSide(name, after) },
    };
  }

  const newest = await loadNewestVersion(loadDocument, name);

  if (!newest.success)
  {
    return newest;
  }

  if (newest.value === null)
  {
    const nameText = formatPackageDisplayName(name);

    return {
      success: false,
      error: {
        code: 'version-unsatisfied',
        message: `Each version of ${nameText} is yanked or unpublished, so none counts as the newest one.`,
        fix: `Name the later version too, as \`${
          formatPairCall(name, before)
        }\` does. \`bell info ${nameText}\` lists the yanked ones.`,
      },
    };
  }

  return {
    success: true,
    value: {
      kind: 'pair',
      name: name,
      before: beforeSide,
      after: buildNewestLaterSide({ name: name, before: before, newest: newest.value }),
    },
  };
};

const loadProjectPair = async (
  loadDocument: LoadDocument,
  startFolderPath: string,
): Promise<BellResult<ComparedPair | DiffResultNoPublishedVersion>> =>
{
  const project = await loadProject(startFolderPath);

  if (!project.success)
  {
    return project;
  }

  const { name, version, private: isPrivate } = project.value.manifest;
  const unpublished: DiffResultNoPublishedVersion = { kind: 'no-published-version', name: name, version: version };

  // No request tells the registry of a private package.
  if (isPrivate)
  {
    return { success: true, value: unpublished };
  }

  const newest = await loadNewestVersion(loadDocument, name);

  if (!newest.success)
  {
    return newest.error.code === 'not-found' ? { success: true, value: unpublished } : newest;
  }

  return {
    success: true,
    value: newest.value === null
      ? unpublished
      : { kind: 'pair', name: name, before: buildProjectBaseSide(name, newest.value), after: null },
  };
};

const toComparedVersion = ({ document, origin }: LoadedContracts): ComparedVersion =>
{
  return { version: document.version, compiler: document.compiler, origin: origin };
};

const formatRaise = (target: RaiseTarget): string =>
{
  return target.version === null
    ? `a ${target.level} raise, past the largest number a version holds`
    : `a ${target.level} raise, to ${target.version}`;
};

const formatVersionRaise = (raise: VersionRaise, version: Version): string =>
{
  const { least, most } = raise;

  if (most.isReached)
  {
    return `Version ${version} is raised far enough for these changes`;
  }

  if (isRaiseCertain(raise))
  {
    return `The next version takes ${formatRaise(most)}`;
  }

  const mostText = formatRaise(most);

  return least.isReached
    ? `Version ${version} is raised far enough, but where an unknown change breaks callers, it takes ${mostText}`
    : `The next version takes ${formatRaise(least)}, but where an unknown change breaks callers, ${mostText}`;
};

const listVersionRaiseBlocks = (raise: VersionRaise, version: Version): Block[] =>
{
  const targets = isRaiseCertain(raise) ? [raise.most] : [raise.least, raise.most];
  const steps = targets.flatMap((target): NextStep[] =>
  {
    return target.isReached || target.version === null
      ? []
      : [{ command: `version ${target.version}`, text: `a ${target.level} raise` }];
  });

  return [
    buildNote(formatVersionRaise(raise, version)),
    ...(steps.length === 0 ? [] : [buildNext(...steps)]),
  ];
};

export const diffCommand: Command<'diff', DiffResult> = {
  run: async (input, context) =>
  {
    const [firstPositional, ...otherPositionals] = input.positionals;
    const loadDocument = buildRunDocumentLoader(context);
    const loadToolchains = buildRunToolchainLoader(context);
    const pair = firstPositional === undefined
      ? await loadProjectPair(loadDocument, context.cwd)
      : await loadPublishedPair(loadDocument, [firstPositional, ...otherPositionals]);

    if (!pair.success)
    {
      return pair;
    }

    if (pair.value.kind === 'no-published-version')
    {
      return { success: true, value: pair.value };
    }

    const { name } = pair.value;
    const loadSide = (side: PublishedSide): Promise<BellResult<LoadedContracts>> =>
    {
      return loadVersionContracts({
        context: context,
        commandText: COMMAND_TEXT,
        name: name,
        version: side.version,
        fixes: side.fixes,
        loadDocument: loadDocument,
        loadToolchains: loadToolchains,
      });
    };
    // One after the other, since the second one finds the toolchain and the packages the first one downloaded. The
    // project comes first, since its faults are the ones its author can mend.
    const after = pair.value.after === null
      ? await loadProjectContracts({ context: context, commandText: COMMAND_TEXT })
      : await loadSide(pair.value.after);

    if (!after.success)
    {
      return after;
    }

    const before = await loadSide(pair.value.before);

    if (!before.success)
    {
      return before;
    }

    const comparison = compareContracts(before.value.document, after.value.document);

    return {
      success: true,
      value: {
        kind: 'compared',
        name: name,
        before: toComparedVersion(before.value),
        after: toComparedVersion(after.value),
        ...comparison,
        versionRaise: pair.value.after === null
          ? findVersionRaise({
            publishedVersion: before.value.document.version,
            nextVersion: after.value.document.version,
            changes: comparison.changes,
          })
          : null,
        failsOnWeaker: input.options['fail-on-weaker'],
      },
    };
  },
  blocks: (result, reader) =>
  {
    if (result.kind === 'no-published-version')
    {
      const nameText = formatPackageDisplayName(result.name);

      return [buildNote(`${nameText} has no published version, so there is nothing to compare the project with`)];
    }

    const { name, before, after, versionRaise } = result;
    const beforeText = formatPackageVersionDisplayName(name, before.version);
    const sides = versionRaise === null
      ? { before: before.version, after: formatPackageVersionDisplayName(name, after.version) }
      : { before: beforeText, after: 'The project' };

    return [
      ...listContractChangeBlocks({
        comparison: result,
        sides: {
          before: { text: sides.before, compiler: before.compiler },
          after: { text: sides.after, compiler: after.compiler },
        },
        reader: reader,
      }),
      ...(versionRaise === null ? [] : listVersionRaiseBlocks(versionRaise, after.version)),
    ];
  },
  exitStatus: (result) =>
  {
    return result.kind === 'compared' && result.failsOnWeaker ? getContractChangesExitStatus(result) : 0;
  },
};
