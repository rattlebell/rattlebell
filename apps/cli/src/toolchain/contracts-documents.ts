import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { InstalledToolchain, ProjectRun, ProofCrate } from '@rattlebell/proof-system/proof-system';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { BUILT_CONTRACTS_DOCUMENT_MAX_BYTES } from '@rattlebell/contract/limits';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildContractsDocument } from '@rattlebell/proof-system/contracts-document';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import type { CommandContext } from '../command.ts';
import type { ProjectWorkFolder } from '../lib/store.ts';
import type { ComparedVersion, VersionsComparison } from '../resolve/contracts/contract-change.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { VersionFixes } from '../resolve/version-fixes.ts';
import type { CompilerCommandText } from './host.ts';
import type { SourcesTexts } from './project-build.ts';
import type { CompilerRun } from './project-run.ts';

import { createFolder } from '../lib/file-system.ts';
import { formatNumber } from '../lib/format-number.ts';
import { findNotStoredError } from '../lib/offline.ts';
import { runInStoreWorkFolder } from '../lib/work-folder.ts';
import { compareContracts } from '../resolve/contracts/compare-contracts.ts';
import { formatResolvedPackage } from '../resolve/published-package.ts';
import { buildNoToolchainListedError, findVersionToolchain } from '../resolve/toolchain-lock.ts';
import { buildNamedVersionFixes } from '../resolve/version-fixes.ts';
import { buildUnansweredRunError, deriveSourcesTexts } from './project-build.ts';
import { openBuildRun, openLockedToolchain, rootRunAtCrate, runProjectCommand, toBuildKey } from './project-run.ts';
import { installBuildToolchain } from './project-toolchain.ts';
import { findMissingBuildTexts, loadPublishedProject, resolveReportedPackage } from './published-project.ts';

export const DIFF_COMMAND_TEXT = 'bell diff';

type PublishedVersion = {
  name: PackageName;
  version: Version;
};

type ContractsParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
};

type VersionContractsParams = ContractsParams & PublishedVersion & Pick<ProjectRun, 'isInterrupted'> & {
  fixes: VersionFixes;
  // Both built once per run of a command, so what they load is read once.
  loadDocument: LoadDocument;
  loadToolchains: LoadToolchains;
};

const formatCrate = (crate: Pick<ProofCrate, 'name' | 'version'>): string =>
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
    run: Pick<ProjectRun, 'isInterrupted'>;
    workFolderPath: string;
    // Where the document would pass its limit.
    tooLargeFix: string;
  },
): Promise<BellResult<ContractsDocument>> =>
{
  const rootCrate = getRootCrate(params.run.project);

  params.context.report({
    kind: 'activity',
    label: `Reading the contracts of ${formatCrate(rootCrate)}`,
    progress: null,
  });

  const outcome = await params.proofSystem.loadContracts({
    ...params.run,
    // Without programs, since they offer nothing and a fault of one would end the run.
    project: { ...params.run.project, programs: noPackagePrograms },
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

  if (!document.success)
  {
    return {
      success: false,
      error: buildDocumentTooLargeError({
        crate: rootCrate,
        sizeBytes: document.error.sizeBytes,
        fix: params.tooLargeFix,
      }),
    };
  }

  // Gives a built document the type of a served one, whose functions carry findings.
  return { success: true, value: contractsDocumentSchema.parse(document.value) };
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

// null offline, and where the registry has none, which a registry without the route says too.
export const loadServedContracts = async (
  params: PublishedVersion & { context: CommandContext; },
): Promise<BellResult<LoadedContracts | null>> =>
{
  if (params.context.offline !== null)
  {
    return { success: true, value: null };
  }

  params.context.report({
    kind: 'activity',
    label: `Asking the registry for the contracts of ${formatCrate(params)}`,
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

  switch (reading.value.state)
  {
    case 'available':
      // The schema drops the state, which is no field of the document.
      return {
        success: true,
        value: { origin: 'registry', document: contractsDocumentSchema.parse(reading.value) },
      };
    case 'pending':
    case 'none':
      return { success: true, value: null };
  }
};

const buildVersionContracts = async (params: VersionContractsParams): Promise<BellResult<LoadedContracts>> =>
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

  const { proofSystem, run } = opened.value;
  const sourceFix = formatVersionSourceFix(params, resolved.value);
  const document = await runInStoreWorkFolder({
    store: params.context.store,
    jobName: 'contracts-build',
    run: (workFolderPath) =>
    {
      return buildDocument({
        proofSystem: proofSystem,
        run: params.isInterrupted === undefined ? run : { ...run, isInterrupted: params.isInterrupted },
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

// The contracts of one published version, whatever its age and whether it is yanked: the document of the registry, and
// where it holds none, one built on this machine. It reads and writes no folder of the user.
export const loadVersionContracts = async (params: VersionContractsParams): Promise<BellResult<LoadedContracts>> =>
{
  const served = await loadServedContracts(params);

  if (!served.success)
  {
    return served;
  }

  return served.value === null
    ? buildVersionContracts(params)
    : { success: true, value: served.value };
};

// The contracts of the installed project as its files stand, or of a crate below it, with the toolchain the project pins
// and the versions it locks.
export const loadProjectContracts = async (
  params: ContractsParams & {
    // null for the project itself.
    crateName: PackageName | null;
    workFolderName: ProjectWorkFolder['name'];
  },
): Promise<BellResult<LoadedContracts>> =>
{
  const document = await runProjectCommand({
    context: params.context,
    commandText: params.commandText,
    workFolderName: params.workFolderName,
    open: (runParams) => openBuildRun({ ...runParams, target: PROVING_COMPILER_TARGET }),
    run: (opened, workFolderPath) =>
    {
      const rooted = params.crateName === null
        ? opened
        : rootRunAtCrate(opened, { name: params.crateName, programs: noPackagePrograms });
      const sourcesTexts = deriveSourcesTexts({
        rootCrate: getRootCrate(rooted.run.project),
        projectName: opened.project.manifest.name,
        commandText: params.commandText,
      });

      return buildDocument({
        proofSystem: rooted.proofSystem,
        run: rooted.run,
        context: params.context,
        workFolderPath: workFolderPath,
        ...sourcesTexts,
        tooLargeFix: params.crateName === null
          ? `Offer fewer functions and types from the project, or shorten their contracts and doc comments, then run \`${params.commandText}\` again.`
          : `${
            buildNamedVersionFixes(params.commandText, params.crateName).sourceAtFault
          }, or, for a path dependency, offer fewer functions and types from it.`,
      });
    },
  });

  return document.success
    ? { success: true, value: { origin: 'project-build', document: document.value } }
    : document;
};

const toComparedVersion = ({ document, origin }: LoadedContracts): ComparedVersion =>
{
  return { version: document.version, compiler: document.compiler, origin: origin };
};

// One after the other, since the second one finds the toolchain and the packages the first one downloaded. The later one
// comes first, since it can be the project at hand, whose faults are the ones its author can mend.
export const loadContractsComparison = async (params: {
  loadBefore: () => Promise<BellResult<LoadedContracts>>;
  loadAfter: () => Promise<BellResult<LoadedContracts>>;
}): Promise<BellResult<VersionsComparison>> =>
{
  const after = await params.loadAfter();

  if (!after.success)
  {
    return after;
  }

  const before = await params.loadBefore();

  if (!before.success)
  {
    return before;
  }

  return {
    success: true,
    value: {
      before: toComparedVersion(before.value),
      after: toComparedVersion(after.value),
      ...compareContracts(before.value.document, after.value.document),
    },
  };
};
