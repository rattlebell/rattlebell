import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type { RaiseTarget, VersionRaise } from '@rattlebell/contracts-comparison/version-raise';

import { join, resolve } from 'node:path';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { findNewestResolvableVersion } from '@rattlebell/contract/package-document';
import { cutMessage } from '@rattlebell/contract/reported-text';
import { versionSchema } from '@rattlebell/contract/versions';
import { listWeakeningChanges } from '@rattlebell/contracts-comparison/contract-change';
import { findVersionRaise, isRaiseCertain } from '@rattlebell/contracts-comparison/version-raise';

import type { Command, CommandContext } from '../command.ts';
import type { Block, NextStep } from '../output/blocks.ts';
import type { VersionsComparison } from '../resolve/contracts/versions-comparison.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { VersionFixes } from '../resolve/version-fixes.ts';

import { refuseArguments } from '../command.ts';
import { formatPackageArgument, parseVersionPairArguments } from '../lib/package-arguments.ts';
import { loadManifest, loadProject } from '../lib/project.ts';
import { parseSarifPath, saveSarifReport } from '../lib/sarif-report.ts';
import { buildNext, buildNote } from '../output/blocks.ts';
import {
  buildChangeLine,
  getContractChangesExitStatus,
  listContractChangeBlocks,
  tierGroups,
} from '../output/contract-changes.ts';
import { formatSarif } from '../output/sarif.ts';
import { DIFF_COMMAND_TEXT } from '../resolve/contracts/diff-command.ts';
import { compareLoadedContracts } from '../resolve/contracts/versions-comparison.ts';
import { buildNamedVersionFixes, formatCheckHint } from '../resolve/version-fixes.ts';
import {
  loadContractsComparison,
  loadProjectContracts,
  loadVersionContracts,
} from '../toolchain/contracts-documents.ts';
import { buildRunDocumentLoader } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

type DiffResultCompared = VersionsComparison & {
  kind: 'compared';
  name: PackageName;
  // For a project and its base. The base has no local folder when it is a published version.
  projectFolders?: { before: string | null; after: string; };
  // Only a comparison with the newest version chosen by bell suggests a raise.
  versionRaise: VersionRaise | null;
  failsOnWeaker: boolean;
};

// Of a project that is private, or has no version that is published and not yanked.
type DiffResultNoPublishedVersion = {
  kind: 'no-published-version';
  name: PackageName;
  version: Version;
};

export type DiffResult = (DiffResultCompared | DiffResultNoPublishedVersion) & { sarifFile?: string; };

type PublishedSide = {
  version: Version;
  // Those that suit who chose the version, the person or bell.
  fixes: VersionFixes;
};

type ComparedPair = {
  kind: 'pair';
  name: PackageName;
  before: PublishedSide;
  after: PublishedSide | { projectFolder: string; };
};

const buildNamedSide = (name: PackageName, version: Version): PublishedSide =>
{
  return { version: version, fixes: buildNamedVersionFixes(DIFF_COMMAND_TEXT, name) };
};

// The call that names the later version too, where the person named the earlier one alone.
const formatPairCall = (name: PackageName, before: Version): string =>
{
  return `${DIFF_COMMAND_TEXT} ${formatPackageArgument(name, before)} ${formatPackageDisplayName(name)}@<version>`;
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

const buildProjectBaseSide = (name: PackageName, version: Version): PublishedSide =>
{
  const alternative = `\`${DIFF_COMMAND_TEXT} --against-version <version>\``;

  return {
    version: version,
    fixes: {
      notTaken: `Wait for ${
        formatPackageVersionDisplayName(name, version)
      } to pass or choose an accepted version with ${alternative}. ${formatCheckHint(name)}.`,
      sourceAtFault: `Compare the project with another release using ${alternative}`,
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
  againstVersion: Version | null,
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
    return againstVersion === null
      ? { success: true, value: unpublished }
      : refuseArguments('diff', 'The project is private. Compare it with another checkout using --against <folder>.');
  }

  if (againstVersion !== null)
  {
    return {
      success: true,
      value: {
        kind: 'pair',
        name: name,
        before: buildNamedSide(name, againstVersion),
        after: { projectFolder: project.value.folderPath },
      },
    };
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
      : {
        kind: 'pair',
        name: name,
        before: buildProjectBaseSide(name, newest.value),
        after: { projectFolder: project.value.folderPath },
      },
  };
};

// These sentences speak of the next version of a project, which bell alone suggests, so they stand here and not beside
// the shared words of a comparison.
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

const readProjectContracts = (context: CommandContext): Promise<BellResult<LoadedContracts>> =>
{
  return loadProjectContracts({
    context: context,
    commandText: DIFF_COMMAND_TEXT,
    crateName: null,
    workFolderName: 'contracts',
  });
};

// The folder given to --against is the earlier side, whatever version either project declares.
const compareProjects = async (
  context: CommandContext,
  folder: string,
  failsOnWeaker: boolean,
): Promise<BellResult<DiffResultCompared>> =>
{
  const project = await loadProject(context.cwd);

  if (!project.success)
  {
    return project;
  }

  // Check this exact folder. Searching its parents could silently compare the project with itself.
  const beforeFolder = resolve(context.cwd, folder);
  const manifest = await loadManifest(beforeFolder);

  if (!manifest.success)
  {
    return manifest;
  }

  const { name } = project.value.manifest;

  if (manifest.value.name !== name)
  {
    return refuseArguments(
      'diff',
      `--against needs another folder of ${formatPackageDisplayName(name)}. The folder ${beforeFolder} holds ${
        formatPackageDisplayName(manifest.value.name)
      }.`,
    );
  }

  const after = await readProjectContracts(context);

  if (!after.success)
  {
    return after;
  }

  const before = await readProjectContracts({ ...context, cwd: beforeFolder });

  if (!before.success)
  {
    return {
      success: false,
      error: { ...before.error, message: `In the project at ${beforeFolder}: ${before.error.message}` },
    };
  }

  if (before.value.document.name !== name || after.value.document.name !== name)
  {
    return refuseArguments('diff', 'The package name changed during the comparison. Run bell diff --against again.');
  }

  return {
    success: true,
    value: {
      kind: 'compared',
      name: name,
      ...compareLoadedContracts(before.value, after.value),
      projectFolders: { before: beforeFolder, after: project.value.folderPath },
      versionRaise: null,
      failsOnWeaker: failsOnWeaker,
    },
  };
};

const compare: Command<'diff', DiffResult>['run'] = async (input, context) =>
{
  const { against } = input.options;
  const base = versionSchema.nullable().safeParse(input.options['against-version']);

  if (!base.success || (base.data !== null && (against !== null || input.positionals.length !== 0)))
  {
    return refuseArguments(
      'diff',
      '--against-version takes one exact version such as 1.2.3. Leave out --against and package arguments.',
    );
  }

  if (against !== null)
  {
    if (against === '' || input.positionals.length !== 0)
    {
      return refuseArguments(
        'diff',
        '--against takes a project folder. Leave out published versions with this option.',
      );
    }

    return compareProjects(context, against, input.options['fail-on-weaker']);
  }

  const [firstPositional, ...otherPositionals] = input.positionals;
  const loadDocument = buildRunDocumentLoader(context);
  const loadToolchains = buildRunToolchainLoader(context);
  const pair = firstPositional === undefined
    ? await loadProjectPair(loadDocument, context.cwd, base.data)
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
      commandText: DIFF_COMMAND_TEXT,
      name: name,
      version: side.version,
      fixes: side.fixes,
      loadDocument: loadDocument,
      loadToolchains: loadToolchains,
    });
  };
  const { before, after } = pair.value;
  const isProject = 'projectFolder' in after;
  const comparison = await loadContractsComparison({
    loadBefore: () => loadSide(before),
    loadAfter: () => isProject ? readProjectContracts(context) : loadSide(after),
  });

  if (!comparison.success)
  {
    return comparison;
  }

  return {
    success: true,
    value: {
      kind: 'compared',
      name: name,
      ...comparison.value,
      ...(isProject ? { projectFolders: { before: null, after: after.projectFolder } } : {}),
      versionRaise: isProject && base.data === null
        ? findVersionRaise({
          publishedVersion: comparison.value.before.version,
          nextVersion: comparison.value.after.version,
          changes: comparison.value.changes,
        })
        : null,
      failsOnWeaker: input.options['fail-on-weaker'],
    },
  };
};

const getDiffExitStatus = (result: DiffResult): number =>
{
  return result.kind === 'compared' && result.failsOnWeaker ? getContractChangesExitStatus(result) : 0;
};

// Share the changes, wording and severity with the workflow annotations. Only a declaration in the later
// checkout has a location in the workspace. A removed declaration or a published release has none.
const listDiffFindings = (result: DiffResult) =>
{
  if (result.kind === 'no-published-version')
  {
    return [];
  }

  return listWeakeningChanges(result).map((change) =>
  {
    const { text, details } = buildChangeLine(change);
    const level: WorkflowAnnotation['level'] = result.failsOnWeaker ? 'error' : 'warning';

    return {
      ruleId: `${change.tier}-contract-change`,
      level: level,
      title: `${tierGroups[change.tier].title} in ${formatPackageDisplayName(result.name)}`,
      message: [text, ...details].join('\n'),
      place: result.projectFolders === undefined ? null : change.afterPlace,
    };
  });
};

const listDiffAnnotations = (result: DiffResult): WorkflowAnnotation[] =>
{
  return listDiffFindings(result).map(({ level, title, message, place }) =>
  {
    const annotation: WorkflowAnnotation = { level: level, title: cutMessage(title), message: cutMessage(message) };

    if (result.kind === 'compared' && result.projectFolders !== undefined && place !== null)
    {
      annotation.place = {
        filePath: join(result.projectFolders.after, place.path),
        line: place.line,
        column: place.column,
      };
    }

    return annotation;
  });
};

export const diffCommand: Command<'diff', DiffResult> = {
  run: async (input, context) =>
  {
    const report = parseSarifPath('diff', context.cwd, input.options);

    if (!report.success)
    {
      return report;
    }

    const comparison = await compare(input, context);
    const filePath = report.value;

    if (!comparison.success || filePath === null)
    {
      return comparison;
    }

    const result = comparison.value;
    const saved = await saveSarifReport({
      command: 'diff',
      filePath: filePath,
      overwrite: input.options.overwrite,
      content: formatSarif({
        command: 'diff',
        bellVersion: context.bellVersion,
        properties: {
          compared: result.kind === 'compared',
          changes: result.kind === 'compared' ? result.changes.length : 0,
          exitStatus: getDiffExitStatus(result),
        },
        findings: listDiffFindings(result),
      }),
    });

    return saved.success ? { success: true, value: { ...result, sarifFile: filePath } } : saved;
  },
  blocks: (result, reader) =>
  {
    const report = result.sarifFile === undefined
      ? []
      : [buildNote(`Wrote the SARIF report to ${toOneLine(result.sarifFile)}`)];

    if (result.kind === 'no-published-version')
    {
      const nameText = formatPackageDisplayName(result.name);

      return [
        buildNote(`${nameText} has no published version, so there is nothing to compare the project with`),
        ...report,
      ];
    }

    if (result.projectFolders !== undefined && result.projectFolders.before !== null)
    {
      const sides = { before: `the project in ${toOneLine(result.projectFolders.before)}`, after: 'The project' };

      return [...listContractChangeBlocks({ comparison: result, sides: sides, reader: reader }), ...report];
    }

    const { name, before, after, versionRaise } = result;
    const beforeText = formatPackageVersionDisplayName(name, before.version);
    const sides = result.projectFolders === undefined
      ? { before: before.version, after: formatPackageVersionDisplayName(name, after.version) }
      : { before: beforeText, after: 'The project' };

    return [
      ...listContractChangeBlocks({ comparison: result, sides: sides, reader: reader }),
      ...(versionRaise === null ? [] : listVersionRaiseBlocks(versionRaise, after.version)),
      ...report,
    ];
  },
  annotations: listDiffAnnotations,
  exitStatus: getDiffExitStatus,
};
