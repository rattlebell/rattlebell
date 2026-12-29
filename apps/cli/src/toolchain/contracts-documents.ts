import type { BuiltContractsDocument, ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { InstalledToolchain, ProofCrate } from '@rattlebell/proof-system/proof-system';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildContractsDocument } from '@rattlebell/proof-system/contracts-document';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import type { CommandContext } from '../command.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { CompilerCommandText } from './host.ts';
import type { SourcesTexts } from './project-build.ts';
import type { CompilerRun } from './project-run.ts';

import { createFolder } from '../lib/file-system.ts';
import { formatNumber } from '../lib/format-number.ts';
import { findNotStoredError, nameEachMissingDocument } from '../lib/offline.ts';
import { runInNewWorkFolder } from '../lib/work-folder.ts';
import { formatResolvedPackage, resolvePublishedPackage } from '../resolve/published-package.ts';
import { buildNoToolchainListedError, findVersionToolchain } from '../resolve/toolchain-lock.ts';
import { buildProjectSourcesTexts, buildUnansweredRunError } from './project-build.ts';
import { openBuildRun, openLockedToolchain, runProjectCommand, toBuildKey } from './project-run.ts';
import { installBuildToolchain } from './project-toolchain.ts';
import { findMissingBuildTexts, loadPublishedProject } from './published-project.ts';

type LoadedContractsServed = {
  origin: 'registry';
  document: ContractsDocument;
};

type LoadedContractsBuilt = {
  // On this machine, from the source of a published version or of the project at hand.
  origin: 'version-build' | 'project-build';
  document: BuiltContractsDocument;
};

export type LoadedContracts = LoadedContractsServed | LoadedContractsBuilt;

type ContractsParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
};

type VersionContractsParams = ContractsParams & {
  name: PackageName;
  version: Version;
  // Both built once per run of a command, so what they load is read once.
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
};

// A dot name, which no package name can take, so it never meets a folder of the package store.
const WORK_FOLDER_PREFIX = '.contracts-build-';

const formatCrate = (crate: ProofCrate): string =>
{
  return formatPackageVersionDisplayName(crate.name, crate.version);
};

const buildDocumentTooLargeError = (crate: ProofCrate, sizeBytes: number, fix: string): BellError =>
{
  return {
    code: 'build-failed',
    message: `The contracts of ${formatCrate(crate)} take ${formatNumber(sizeBytes)} bytes, and bell reads at most ${
      formatNumber(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES)
    }.`,
    fix: fix,
  };
};

const buildDocument = async (
  params: CompilerRun<InstalledToolchain> & SourcesTexts & {
    context: CommandContext;
    workFolderPath: string;
    // Where the document would pass its limit.
    tooLargeFix: string;
  },
): Promise<BellResult<BuiltContractsDocument>> =>
{
  const rootCrate = getRootCrate(params.run.project);

  params.context.report({
    kind: 'activity',
    label: `Reading the contracts of ${formatCrate(rootCrate)}`,
    progress: null,
  });

  const outcome = await params.proofSystem.loadContracts({
    ...params.run,
    workFolderPath: params.workFolderPath,
    timeoutSeconds: null,
  });

  if (!outcome.success)
  {
    return outcome;
  }

  if (outcome.value.kind !== 'loaded')
  {
    return { success: false, error: buildUnansweredRunError(outcome.value, params) };
  }

  const document = buildContractsDocument(
    { name: rootCrate.name, version: rootCrate.version, compiler: params.run.toolchain.compiler },
    outcome.value,
  );

  return document.success ? document : {
    success: false,
    error: buildDocumentTooLargeError(rootCrate, document.error.sizeBytes, params.tooLargeFix),
  };
};

const resolveVersion = async (params: VersionContractsParams): Promise<BellResult<ResolvedPackage>> =>
{
  const packageText = formatPackageDisplayName(params.name);

  params.context.report({ kind: 'activity', label: `Resolving ${packageText}`, progress: null });

  return nameEachMissingDocument(params.loadDocument, (loadDocument) =>
  {
    return resolvePublishedPackage({
      name: params.name,
      version: params.version,
      otherVersionFix:
        `Name another version of ${packageText}, one the platform proved; \`bell info ${packageText}\` shows the check of each.`,
      loadDocument: loadDocument,
      // Reading contracts installs nothing and runs nothing of the package.
      context: buildCandidateContext({ now: params.context.now(), young: { kind: 'take' }, yanked: 'take' }),
    });
  });
};

const chooseToolchain = async (
  params: VersionContractsParams,
  resolved: ResolvedPackage,
): Promise<BellResult<LockedCompilerToolchain>> =>
{
  const toolchains = await params.loadToolchains();

  if (!toolchains.success)
  {
    const notStoredError = toolchains.error.code === 'not-stored'
      ? findNotStoredError(
        await findMissingBuildTexts({ context: params.context, resolved: resolved, toolchain: null }),
      )
      : null;

    return { success: false, error: notStoredError ?? toolchains.error };
  }

  const toolchain = findVersionToolchain(toolchains.value, resolved.provedWith);

  return toolchain === null
    ? { success: false, error: buildNoToolchainListedError(toolchains.value) }
    : { success: true, value: toolchain };
};

// The user cannot mend the source of others. Its archive is unpacked once anything of it can be at fault.
const formatVersionSourceFix = (params: ContractsParams, resolved: ResolvedPackage): string =>
{
  const folderPath = params.context.store.getPackageFolderPath({
    name: resolved.name,
    version: resolved.version.version,
    integrity: resolved.version.integrity,
  });

  return `Run \`${params.commandText}\` with another version of ${
    formatPackageDisplayName(resolved.name)
  }, or read the contracts in the source of this one, which is unpacked at ${folderPath}.`;
};

const openVersionRun = async (
  params: ContractsParams,
  resolved: ResolvedPackage,
  toolchain: LockedCompilerToolchain,
): Promise<BellResult<CompilerRun<InstalledToolchain>>> =>
{
  const { store } = params.context;
  // docker starts in it, and a machine that installed nothing yet has none.
  const storeFolder = await createFolder({ folderPath: store.rootFolderPath });

  if (!storeFolder.success)
  {
    return storeFolder;
  }

  const opened = await openLockedToolchain({
    context: params.context,
    commandText: params.commandText,
    target: PROVING_COMPILER_TARGET,
    locked: toolchain,
    folderPath: store.rootFolderPath,
    toKey: toBuildKey,
    findMissingFileTexts: () =>
    {
      return findMissingBuildTexts({ context: params.context, resolved: resolved, toolchain: toolchain });
    },
    refuseAbsent: null,
    loadToolchain: installBuildToolchain,
  });

  if (!opened.success)
  {
    return opened;
  }

  const project = await loadPublishedProject({
    context: params.context,
    resolved: resolved,
    commandText: params.commandText,
    mismatchFix: formatVersionSourceFix(params, resolved),
  });

  return project.success
    ? {
      success: true,
      value: { proofSystem: opened.value.proofSystem, run: { ...opened.value.run, project: project.value } },
    }
    : project;
};

// The contracts of one published version, whatever its age and whether it is yanked. It reads and writes no folder of
// the user.
export const loadVersionContracts = async (params: VersionContractsParams): Promise<BellResult<LoadedContracts>> =>
{
  const resolved = await resolveVersion(params);

  if (!resolved.success)
  {
    return resolved;
  }

  const toolchain = await chooseToolchain(params, resolved.value);

  if (!toolchain.success)
  {
    return toolchain;
  }

  const opened = await openVersionRun(params, resolved.value, toolchain.value);

  if (!opened.success)
  {
    return opened;
  }

  const sourceFix = formatVersionSourceFix(params, resolved.value);
  const document = await runInNewWorkFolder({
    parentFolderPath: params.context.store.rootFolderPath,
    prefix: WORK_FOLDER_PREFIX,
    run: (workFolderPath) =>
    {
      return buildDocument({
        ...opened.value,
        context: params.context,
        workFolderPath: workFolderPath,
        sourcesText: `the source of ${formatResolvedPackage(resolved.value)} or of a package below it`,
        rejectedFix: sourceFix,
        tooLargeFix: sourceFix,
      });
    },
    // It harms nothing, and the sweep of a later build takes it.
    reportLeftover: () => null,
  });

  return document.success
    ? { success: true, value: { origin: 'version-build', document: document.value } }
    : document;
};

// The contracts of the installed project as its files stand, with the toolchain it pins.
export const loadProjectContracts = async (params: ContractsParams): Promise<BellResult<LoadedContracts>> =>
{
  const document = await runProjectCommand({
    context: params.context,
    commandText: params.commandText,
    workFolder: { name: 'contracts', holderText: params.commandText },
    open: (runParams) => openBuildRun({ ...runParams, target: PROVING_COMPILER_TARGET }),
    run: (opened, workFolderPath) =>
    {
      return buildDocument({
        proofSystem: opened.proofSystem,
        run: opened.run,
        context: params.context,
        workFolderPath: workFolderPath,
        ...buildProjectSourcesTexts(params.commandText),
        tooLargeFix:
          `Offer fewer functions and types from the project, or shorten their contracts and doc comments, then run \`${params.commandText}\` again.`,
      });
    },
  });

  return document.success
    ? { success: true, value: { origin: 'project-build', document: document.value } }
    : document;
};
