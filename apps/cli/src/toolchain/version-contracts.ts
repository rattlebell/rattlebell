import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { VersionSource } from '../resolve/version-source.ts';
import type { CompilerCommandText } from './host.ts';
import type { PreparedBuild } from './published-source.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { findOwnEntry } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { findRegistryVersion } from '../lib/locked-packages.ts';
import { nameEachMissingDocument } from '../lib/offline.ts';
import { findMissingTarballTexts } from '../lib/package-downloads.ts';
import { buildNoToolchainListedError, findPublishedBuildToolchain, loadListed } from '../resolve/toolchain-lock.ts';
import { findNewestReadableVersion, loadVersionSource } from '../resolve/version-source.ts';
import { buildContracts, buildContractsActivity } from './contracts-build.ts';
import { loadInstalledContracts } from './installed-contracts.ts';
import { findStoredRoute, loadCompilerRoute, refuseNotStored } from './project-run.ts';
import {
  buildPublishedSourcesTexts,
  formatOtherVersionFix,
  loadPublishedProject,
  runInPublishedBuild,
} from './published-source.ts';

type NewestOrNamedParams = {
  context: CommandContext;
  commandText: CompilerCommandText;
  name: PackageName;
  // null takes the newest one.
  version: Version | null;
  // Of the project around the command; null outside one.
  lockfile: LockfileFormat2 | null;
  // One per run of a command.
  loadDocument: LoadDocument;
  // One per run of a command.
  loadToolchains: LoadToolchains;
};

type NamedVersionParams = NewestOrNamedParams & { version: Version; };

const loadReadVersion = async (params: NewestOrNamedParams): Promise<BellResult<Version>> =>
{
  if (params.version !== null)
  {
    return { success: true, value: params.version };
  }

  const document = await params.loadDocument(params.name);

  if (!document.success)
  {
    return document;
  }

  const newest = findNewestReadableVersion(document.value);

  return newest.success ? { success: true, value: newest.value.version } : newest;
};

// null where the registry has none, which a registry without the route says too.
const loadServedContracts = async (params: NamedVersionParams): Promise<BellResult<LoadedContracts | null>> =>
{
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

// Whether the lockfile locks this very version and a toolchain to read it with.
// That the install is current is for loadInstalledContracts to check.
const isLockedVersion = (params: NamedVersionParams): boolean =>
{
  return params.lockfile?.toolchain !== undefined
    && findRegistryVersion(findOwnEntry(params.lockfile.packages, params.name)) === params.version;
};

// Settles all that can refuse the build before anything is downloaded, and offline all that is missing.
const prepareBuild = async (params: NamedVersionParams, source: VersionSource): Promise<BellResult<PreparedBuild>> =>
{
  const toolchain = await loadListed({
    loadToolchains: params.loadToolchains,
    find: (toolchains) =>
    {
      return findPublishedBuildToolchain({
        toolchains: toolchains,
        provedWith: source.provedWith,
        target: PROVING_COMPILER_TARGET,
      });
    },
    buildAbsentError: buildNoToolchainListedError,
  });

  // Offline without the list of the toolchains goes on, so its one error names everything else that is missing too.
  if (!toolchain.success && toolchain.error.code !== 'not-stored')
  {
    return toolchain;
  }

  const machineRoute = await loadCompilerRoute(
    { context: params.context, commandText: params.commandText, target: PROVING_COMPILER_TARGET },
    params.context.cwd,
  );

  if (!machineRoute.success)
  {
    return machineRoute;
  }

  if (toolchain.success && params.context.offline === null)
  {
    return { success: true, value: { toolchain: toolchain.value, route: machineRoute.value } };
  }

  const tarballTexts = await findMissingTarballTexts(params.context.store, [source.root, ...source.dependencies]);
  const storedRoute = await findStoredRoute({
    context: params.context,
    commandText: params.commandText,
    route: machineRoute.value,
    key: toolchain.success ? toLockedBuild(toolchain.value) : null,
    projectFolderPath: params.context.cwd,
    refuseAbsent: refuseNotStored(tarballTexts),
  });

  if (!storedRoute.success)
  {
    return storedRoute;
  }

  return toolchain.success
    ? { success: true, value: { toolchain: toolchain.value, route: storedRoute.value } }
    : toolchain;
};

const buildVersionContracts = async (params: NamedVersionParams): Promise<BellResult<LoadedContracts>> =>
{
  const source = await nameEachMissingDocument(params.loadDocument, (loadDocument) =>
  {
    return loadVersionSource({ name: params.name, version: params.version, loadDocument: loadDocument });
  });

  if (!source.success)
  {
    return source;
  }

  const prepared = await prepareBuild(params, source.value);

  if (!prepared.success)
  {
    return prepared;
  }

  const { root, dependencies } = source.value;
  const sourceFix = formatOtherVersionFix(params.commandText, params.name);
  const project = await loadPublishedProject({
    context: params.context,
    commandText: params.commandText,
    root: root,
    dependencies: dependencies,
    sourceFix: sourceFix,
  });

  if (!project.success)
  {
    return project;
  }

  return runInPublishedBuild({
    context: params.context,
    commandText: params.commandText,
    prepared: prepared.value,
    // Without programs, since they offer nothing and a fault of one would end the run.
    project: { ...project.value, programs: noPackagePrograms },
    run: (compilerRun, workFolderPath) =>
    {
      params.context.report(buildContractsActivity(params.name));

      return buildContracts({
        ...compilerRun,
        workFolderPath: workFolderPath,
        sourcesTexts: buildPublishedSourcesTexts({
          root: root,
          target: prepared.value.toolchain.compiler.target,
          sourceFix: sourceFix,
        }),
      });
    },
  });
};

// What one published version offers: the document of the registry, and where it holds none, one built on this machine.
export const loadVersionContracts = async (params: NewestOrNamedParams): Promise<BellResult<LoadedContracts>> =>
{
  params.context.report(buildContractsActivity(params.name));

  const version = await loadReadVersion(params);

  if (!version.success)
  {
    return version;
  }

  const named: NamedVersionParams = { ...params, version: version.value };
  const served: BellResult<LoadedContracts | null> = params.context.offline === null
    ? await loadServedContracts(named)
    : { success: true, value: null };

  if (!served.success)
  {
    return served;
  }

  if (served.value !== null)
  {
    return { success: true, value: served.value };
  }

  return isLockedVersion(named)
    ? loadInstalledContracts({ context: params.context, commandText: params.commandText, name: params.name })
    : buildVersionContracts(named);
};
