import type { Readable } from 'node:stream';

import type { RegistryClient } from '@rattlebell/contract/client';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type {
  CompilerArchive,
  ImportedToolchain,
  ListedArchive,
  ListedToolchain,
} from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { InstalledProofToolchain, InstalledToolchain } from '@rattlebell/proof-system/proof-system';

import type { ReportCommandEvent } from '../command.ts';
import type { CompilerStore, LockedRelease } from '../lib/compiler-store.ts';
import type { CompilerCommandText } from './host.ts';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { formatCompilerText } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
import { formatTargetOption } from '../resolve/build-target.ts';
import {
  findListedToolchain,
  findToolchainIntegrityError,
  formatArchiveText,
  formatToolchainChoiceFix,
} from '../resolve/toolchain-lock.ts';

export type ToolchainRegistry = Pick<RegistryClient, 'fetchCompilerArchive'> & {
  toolchains: Pick<RegistryClient['toolchains'], 'getToolchainList'>;
};

export type ToolchainInstallParams = {
  compilers: CompilerStore;
  registry: ToolchainRegistry;
  report: ReportCommandEvent;
  toolchain: LockedCompilerToolchain;
};

export type BuildToolchainInstall = {
  toolchain: InstalledToolchain;
  // false when the store held it already.
  isBuildDownloaded: boolean;
};

export type ProofToolchainInstall = {
  toolchain: InstalledProofToolchain;
  // Each false when the store held it already.
  isBuildDownloaded: boolean;
  isProofKitDownloaded: boolean;
};

const buildToolchainNotListedError = (compiler: CompilerIdentity, listed: ListedToolchain[]): BellError =>
{
  return {
    code: 'toolchain-not-found',
    message: `The registry lists no toolchain of ${
      formatCompilerText(compiler)
    } at the commit ${compiler.commit} for ${compiler.target}, which ${LOCKFILE_FILE_NAME} locks.`,
    fix: formatToolchainChoiceFix(listed),
  };
};

const buildProofKitNotLockedError = (compiler: CompilerIdentity): BellError =>
{
  return {
    code: 'proof-kit-not-found',
    message: `${LOCKFILE_FILE_NAME} locks no proof kit for ${formatCompilerText(compiler)}, and a proof needs one.`,
    fix:
      'Run `bell toolchain install`, which locks the proof kit once the registry lists one, then run the command again.',
  };
};

const buildProofKitNotListedError = (compiler: CompilerIdentity): BellError =>
{
  return {
    code: 'proof-kit-not-found',
    message: `${LOCKFILE_FILE_NAME} locks ${
      formatArchiveText('proof-kit', compiler)
    }, but the registry lists none for it.`,
    fix:
      'Run the command again once `bell toolchain ls` shows a proof kit for it, or install a release that has one with `bell toolchain install <pin>`.',
  };
};

// The entry of the registry for the locked compiler, whose build archive and executable are the locked ones.
const loadListedToolchain = async (
  registry: ToolchainRegistry,
  locked: LockedCompilerToolchain,
): Promise<BellResult<ImportedToolchain>> =>
{
  const list = await registry.toolchains.getToolchainList({});

  if (!list.success)
  {
    return list;
  }

  const listed = findListedToolchain(list.value.toolchains, locked);

  if (!listed.success)
  {
    return listed;
  }

  return listed.value === null
    ? { success: false, error: buildToolchainNotListedError(locked.compiler, list.value.toolchains) }
    : { success: true, value: listed.value };
};

const getListedProofKit = (listed: ImportedToolchain, locked: LockedRelease): BellResult<ListedArchive> =>
{
  if (listed.archives.proofKit === null)
  {
    return { success: false, error: buildProofKitNotListedError(locked.compiler) };
  }

  const mismatch = findToolchainIntegrityError({
    lockedText: formatArchiveText('proof-kit', locked.compiler),
    lockedIntegrity: locked.proofKitIntegrity,
    listedIntegrity: listed.archives.proofKit.integrity,
  });

  return mismatch === null
    ? { success: true, value: listed.archives.proofKit }
    : { success: false, error: mismatch };
};

const downloadArchive = async (
  params: Pick<ToolchainInstallParams, 'registry' | 'report'> & {
    archive: CompilerArchive;
    addToStore: (archive: Readable) => Promise<BellResult<{ folderPath: string; }>>;
  },
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const archiveText = formatArchiveText(params.archive.kind, params.archive.compiler);
  params.report({ kind: 'activity', label: `Downloading and unpacking ${archiveText}`, progress: null });

  const archiveStream = toServedFileStream({
    answer: await params.registry.fetchCompilerArchive(params.archive),
    fileText: archiveText,
  });

  return archiveStream.success ? params.addToStore(archiveStream.value) : archiveStream;
};

const downloadBuildPart = async (
  params: ToolchainInstallParams,
  listed: ImportedToolchain,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const build = toLockedBuild(params.toolchain);

  return downloadArchive({
    registry: params.registry,
    report: params.report,
    archive: { compiler: build.compiler, kind: 'build', integrity: build.buildIntegrity },
    addToStore: (archive) =>
    {
      return params.compilers.addBuild({
        key: build,
        archive: archive,
        expectedSizeBytes: listed.archives.build.sizeBytes,
      });
    },
  });
};

const downloadProofKit = async (
  params: ToolchainInstallParams & {
    release: LockedRelease;
    listedProofKit: ListedArchive;
  },
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const proofKitText = formatArchiveText('proof-kit', params.release.compiler);
  params.report({
    kind: 'notice',
    text: `A proof needs ${proofKitText}, which is not in the store yet: bell downloads ${
      formatByteSize(params.listedProofKit.sizeBytes)
    }.`,
  });

  return downloadArchive({
    registry: params.registry,
    report: params.report,
    archive: {
      compiler: params.release.compiler,
      kind: 'proof-kit',
      integrity: params.release.proofKitIntegrity,
    },
    addToStore: (archive) =>
    {
      return params.compilers.addProofKit({
        key: params.release,
        archive: archive,
        expectedSizeBytes: params.listedProofKit.sizeBytes,
      });
    },
  });
};

const toInstalledToolchain = (compilers: CompilerStore, toolchain: LockedCompilerToolchain): InstalledToolchain =>
{
  const build = toLockedBuild(toolchain);
  const { compiler, ...integrities } = build;

  return {
    compiler: compiler,
    integrities: integrities,
    folderPath: compilers.getFolderPath(build),
  };
};

const toInstalledProofToolchain = (compilers: CompilerStore, release: LockedRelease): InstalledProofToolchain =>
{
  const { compiler, ...integrities } = release;

  return {
    compiler: compiler,
    integrities: integrities,
    folderPath: compilers.getFolderPath(release),
  };
};

// Enough to build a project. What the store holds is taken without a request, here and in installProofToolchain: its
// folder names the hashes of the archives alone, so the locked compilerIntegrity is then not compared.
export const installBuildToolchain = async (
  params: ToolchainInstallParams,
): Promise<BellResult<BuildToolchainInstall>> =>
{
  const toolchain = toInstalledToolchain(params.compilers, params.toolchain);

  if (await params.compilers.has(toLockedBuild(params.toolchain)))
  {
    return { success: true, value: { toolchain: toolchain, isBuildDownloaded: false } };
  }

  const listed = await loadListedToolchain(params.registry, params.toolchain);

  if (!listed.success)
  {
    return listed;
  }

  const downloaded = await downloadBuildPart(params, listed.value);

  if (!downloaded.success)
  {
    return downloaded;
  }

  return { success: true, value: { toolchain: toolchain, isBuildDownloaded: true } };
};

// The whole release where the store holds it, since its proof kit lets the formatter format more, else the build part
// alone. It never downloads the proof kit, which is several gigabytes.
export const installFormatToolchain = async (
  params: ToolchainInstallParams,
): Promise<BellResult<{ toolchain: InstalledToolchain; }>> =>
{
  const { proofKitIntegrity } = params.toolchain;

  if (proofKitIntegrity !== null)
  {
    const release: LockedRelease = { ...params.toolchain, proofKitIntegrity: proofKitIntegrity };

    if (await params.compilers.has(release))
    {
      return { success: true, value: { toolchain: toInstalledProofToolchain(params.compilers, release) } };
    }
  }

  return installBuildToolchain(params);
};

// As installBuildToolchain, for a command that downloads nothing: it asks the store alone.
export const findStoredBuildToolchain = async (params: {
  compilers: CompilerStore;
  toolchain: LockedCompilerToolchain;
  projectFolderPath: string;
  commandText: CompilerCommandText;
}): Promise<BellResult<{ toolchain: InstalledToolchain; }>> =>
{
  if (await params.compilers.has(toLockedBuild(params.toolchain)))
  {
    return { success: true, value: { toolchain: toInstalledToolchain(params.compilers, params.toolchain) } };
  }

  const { compiler } = params.toolchain;

  return {
    success: false,
    error: {
      code: 'toolchain-not-installed',
      message: `The store does not hold ${
        formatArchiveText('build', compiler)
      }, and \`${params.commandText}\` downloads nothing.`,
      fix: `Run \`bell toolchain install${
        formatTargetOption(compiler.target)
      }\` in ${params.projectFolderPath}, then run \`${params.commandText}\` again.`,
    },
  };
};

// The whole release, which a proof needs. Both archives are compared with the list before either is downloaded, and a
// failure of the proof kit leaves the build part in the store.
export const installProofToolchain = async (
  params: ToolchainInstallParams,
): Promise<BellResult<ProofToolchainInstall>> =>
{
  if (params.toolchain.proofKitIntegrity === null)
  {
    return { success: false, error: buildProofKitNotLockedError(params.toolchain.compiler) };
  }

  const release: LockedRelease = { ...params.toolchain, proofKitIntegrity: params.toolchain.proofKitIntegrity };
  const toolchain = toInstalledProofToolchain(params.compilers, release);

  if (await params.compilers.has(release))
  {
    return {
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: false, isProofKitDownloaded: false },
    };
  }

  const listed = await loadListedToolchain(params.registry, release);

  if (!listed.success)
  {
    return listed;
  }

  const listedProofKit = getListedProofKit(listed.value, release);

  if (!listedProofKit.success)
  {
    return listedProofKit;
  }

  const isBuildInStore = await params.compilers.has(toLockedBuild(release));

  if (!isBuildInStore)
  {
    const buildDownloaded = await downloadBuildPart(params, listed.value);

    if (!buildDownloaded.success)
    {
      return buildDownloaded;
    }
  }

  const proofKitDownloaded = await downloadProofKit({
    ...params,
    release: release,
    listedProofKit: listedProofKit.value,
  });

  if (!proofKitDownloaded.success)
  {
    return proofKitDownloaded;
  }

  return {
    success: true,
    value: { toolchain: toolchain, isBuildDownloaded: !isBuildInStore, isProofKitDownloaded: true },
  };
};
