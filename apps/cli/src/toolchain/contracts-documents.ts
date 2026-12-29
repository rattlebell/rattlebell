import type { BuiltContractsDocument, ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { InstalledToolchain, ProofCrate } from '@rattlebell/proof-system/proof-system';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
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
import { findNotStoredError } from '../lib/offline.ts';
import { runInStoreWorkFolder } from '../lib/work-folder.ts';
import { formatResolvedPackage } from '../resolve/published-package.ts';
import { buildNoToolchainListedError, findVersionToolchain } from '../resolve/toolchain-lock.ts';
import { buildProjectSourcesTexts, buildUnansweredRunError } from './project-build.ts';
import { openBuildRun, openLockedToolchain, runProjectCommand, toBuildKey } from './project-run.ts';
import { installBuildToolchain } from './project-toolchain.ts';
import { findMissingBuildTexts, loadPublishedProject, resolveReportedPackage } from './published-project.ts';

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

// How a person goes on without the contracts of the version. The caller alone knows who chose it, and which calls take
// another one.
export type VersionFixes = {
  // A sentence, for a version bell cannot take.
  notTaken: string;
  // A sentence without its full stop, for a source at fault; the way to that source is joined to it.
  sourceAtFault: string;
};

type VersionContractsParams = ContractsParams & {
  name: PackageName;
  version: Version;
  fixes: VersionFixes;
  // Both built once per run of a command, so what they load is read once.
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
};

const formatCrate = (crate: ProofCrate): string =>
{
  return formatPackageVersionDisplayName(crate.name, crate.version);
};

const buildDocumentTooLargeError = (params: {
  crate: ProofCrate;
  sizeBytes: number;
  fix: string;
}): BellError =>
{
  return {
    code: 'build-failed',
    message: `The contracts of ${formatCrate(params.crate)} take ${
      formatNumber(params.sizeBytes)
    } bytes, and bell reads at most ${formatNumber(BUILT_CONTRACTS_DOCUMENT_MAX_BYTES)}.`,
    fix: params.fix,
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
    error: buildDocumentTooLargeError({
      crate: rootCrate,
      sizeBytes: document.error.sizeBytes,
      fix: params.tooLargeFix,
    }),
  };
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

// The user cannot mend the source of others. Each error that takes this fix comes after the archive was unpacked, so the
// folder it names exists.
const formatVersionSourceFix = (params: VersionContractsParams, resolved: ResolvedPackage): string =>
{
  const folderPath = params.context.store.getPackageFolderPath({
    name: resolved.name,
    version: resolved.version.version,
    integrity: resolved.version.integrity,
  });

  return `${params.fixes.sourceAtFault}, or read the contracts in the source of this one, which is unpacked at ${folderPath}.`;
};

const openVersionRun = async (
  params: VersionContractsParams & {
    resolved: ResolvedPackage;
    toolchain: LockedCompilerToolchain;
  },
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
    locked: params.toolchain,
    folderPath: store.rootFolderPath,
    toKey: toBuildKey,
    findMissingFileTexts: () =>
    {
      return findMissingBuildTexts({ context: params.context, resolved: params.resolved, toolchain: params.toolchain });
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
    resolved: params.resolved,
    commandText: params.commandText,
    mismatchFix: formatVersionSourceFix(params, params.resolved),
  });

  return project.success
    ? {
      success: true,
      value: { proofSystem: opened.value.proofSystem, run: { ...opened.value.run, project: project.value } },
    }
    : project;
};

// null where the registry has none of the version. It answers not-found for a version it does not know and, while it
// lacks the route, for every version; the build tells the two apart.
const findServedDocument = async (params: VersionContractsParams): Promise<BellResult<ContractsDocument | null>> =>
{
  params.context.report({
    kind: 'activity',
    label: `Asking the registry for the contracts of ${formatPackageVersionDisplayName(params.name, params.version)}`,
    progress: null,
  });

  const reading = await params.context.registry.packages.getContractsDocument({
    name: params.name,
    version: params.version,
  });

  if (!reading.success)
  {
    return reading.error.code === 'not-found' ? { success: true, value: null } : reading;
  }

  return { success: true, value: reading.value.state === 'available' ? reading.value : null };
};

const buildVersionContracts = async (params: VersionContractsParams): Promise<BellResult<LoadedContractsBuilt>> =>
{
  const resolved = await resolveReportedPackage({
    report: params.context.report,
    name: params.name,
    version: params.version,
    otherVersionFix: params.fixes.notTaken,
    loadDocument: params.loadDocument,
    // Reading contracts installs nothing and runs nothing of the package.
    context: buildCandidateContext({ now: params.context.now(), young: { kind: 'take' }, yanked: 'take' }),
  });

  if (!resolved.success)
  {
    return resolved;
  }

  const toolchain = await chooseToolchain(params, resolved.value);

  if (!toolchain.success)
  {
    return toolchain;
  }

  const opened = await openVersionRun({ ...params, resolved: resolved.value, toolchain: toolchain.value });

  if (!opened.success)
  {
    return opened;
  }

  const sourceFix = formatVersionSourceFix(params, resolved.value);
  const document = await runInStoreWorkFolder({
    store: params.context.store,
    jobName: 'contracts-build',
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
  });

  return document.success
    ? { success: true, value: { origin: 'version-build', document: document.value } }
    : document;
};

// The contracts of one published version, whatever its age and whether it is yanked: as the registry serves them, else
// built on this machine, which alone works offline. It reads and writes no folder of the user.
export const loadVersionContracts = async (params: VersionContractsParams): Promise<BellResult<LoadedContracts>> =>
{
  if (params.context.offline !== null)
  {
    return buildVersionContracts(params);
  }

  const served = await findServedDocument(params);

  if (!served.success)
  {
    return served;
  }

  return served.value === null
    ? buildVersionContracts(params)
    : { success: true, value: { origin: 'registry', document: served.value } };
};

// The contracts of the installed project as its files stand, with the toolchain it pins.
export const loadProjectContracts = async (params: ContractsParams): Promise<BellResult<LoadedContracts>> =>
{
  const document = await runProjectCommand({
    context: params.context,
    commandText: params.commandText,
    workFolderName: 'contracts',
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
