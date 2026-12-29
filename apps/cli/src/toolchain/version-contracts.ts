import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { VersionSource } from '../resolve/version-source.ts';
import type { CompilerCommandText, CompilerRoute } from './host.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { findOwnEntry } from '@rattlebell/contract/names';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { findRegistryVersion } from '../lib/locked-packages.ts';
import { findNotStoredError, nameEachMissingDocument, TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { findMissingTarballTexts } from '../lib/package-downloads.ts';
import {
  findPublishedBuildToolchain,
  formatToolchainChoiceFix,
  NO_TOOLCHAIN_LISTED_TEXT,
} from '../resolve/toolchain-lock.ts';
import { findNewestReadableVersion, loadVersionSource } from '../resolve/version-source.ts';
import { compilerImage } from './compiler-image.ts';
import { buildContracts, buildContractsActivity } from './contracts-build.ts';
import { COMPILER_IMAGE_TEXT } from './docker/faults.ts';
import { loadDockerImageState } from './docker/start.ts';
import { loadInstalledContracts } from './installed-contracts.ts';
import { findStoredRoute, loadCompilerRoute } from './project-run.ts';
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

// Whether the project installed this very version and a toolchain to read it with.
const isInstalledVersion = (params: NamedVersionParams): boolean =>
{
  return params.lockfile?.toolchain !== undefined
    && findRegistryVersion(findOwnEntry(params.lockfile.packages, params.name)) === params.version;
};

const loadBuildToolchain = async (
  params: NamedVersionParams,
  source: VersionSource,
): Promise<BellResult<LockedCompilerToolchain>> =>
{
  const toolchains = await params.loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const toolchain = findPublishedBuildToolchain({
    toolchains: toolchains.value,
    provedWith: source.provedWith,
    target: PROVING_COMPILER_TARGET,
  });

  return toolchain === null
    ? {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: NO_TOOLCHAIN_LISTED_TEXT,
        fix: formatToolchainChoiceFix(toolchains.value),
      },
    }
    : { success: true, value: toolchain };
};

const loadMissingSourceTexts = (params: NamedVersionParams, source: VersionSource): Promise<string[]> =>
{
  return findMissingTarballTexts(params.context.store, [source.root, ...source.dependencies]);
};

// Of a run offline without the list of the toolchains, so nothing says which archive it needs: names the list beside
// everything else that is missing.
const loadListNotStoredError = async (
  params: NamedVersionParams & { route: CompilerRoute; listError: BellError; },
  source: VersionSource,
): Promise<BellError> =>
{
  const imageState = params.route.kind === 'native' ? null : await loadDockerImageState({
    context: params.context,
    commandText: params.commandText,
    folderPath: params.context.cwd,
    image: compilerImage.reference,
  });

  if (imageState?.kind === 'unavailable')
  {
    return imageState.error;
  }

  return findNotStoredError([
    ...(imageState?.kind === 'missing' ? [COMPILER_IMAGE_TEXT] : []),
    ...await loadMissingSourceTexts(params, source),
    TOOLCHAIN_LIST_TEXT,
  ]) ?? params.listError;
};

type SettledBuild = {
  toolchain: LockedCompilerToolchain;
  route: CompilerRoute;
};

// Settles all that can refuse the build before anything is downloaded, and offline all that is missing.
const settleBuild = async (params: NamedVersionParams, source: VersionSource): Promise<BellResult<SettledBuild>> =>
{
  const toolchain = await loadBuildToolchain(params, source);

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

  if (!toolchain.success)
  {
    return {
      success: false,
      error: await loadListNotStoredError(
        { ...params, route: machineRoute.value, listError: toolchain.error },
        source,
      ),
    };
  }

  if (params.context.offline === null)
  {
    return { success: true, value: { toolchain: toolchain.value, route: machineRoute.value } };
  }

  const sourceTexts = await loadMissingSourceTexts(params, source);
  const storedRoute = await findStoredRoute({
    context: params.context,
    commandText: params.commandText,
    route: machineRoute.value,
    key: toLockedBuild(toolchain.value),
    projectFolderPath: params.context.cwd,
    refuseAbsent: (absent) =>
    {
      return findNotStoredError([
        ...(absent.isImageAbsent ? [COMPILER_IMAGE_TEXT] : []),
        ...sourceTexts,
        ...absent.archiveTexts,
      ]);
    },
  });

  return storedRoute.success
    ? { success: true, value: { toolchain: toolchain.value, route: storedRoute.value } }
    : storedRoute;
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

  const settled = await settleBuild(params, source.value);

  if (!settled.success)
  {
    return settled;
  }

  const { root, dependencies } = source.value;
  const { toolchain, route } = settled.value;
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
    route: route,
    toolchain: toolchain,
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
          target: toolchain.compiler.target,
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

  return isInstalledVersion(named)
    ? loadInstalledContracts({ context: params.context, commandText: params.commandText, name: params.name })
    : buildVersionContracts(named);
};
