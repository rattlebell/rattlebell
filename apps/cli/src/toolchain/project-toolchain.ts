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
import type { CompilerStore, LockedBuild, LockedRelease } from '../lib/compiler-store.ts';

import { toServedFileStream } from '@rattlebell/archive/served-file-stream';
import { formatCompilerText } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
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

const toInstalledToolchain = <TKey extends LockedCompilerToolchain>(compilers: CompilerStore, key: TKey): {
  compiler: CompilerIdentity;
  integrities: Omit<TKey, 'compiler'>;
  folderPath: string;
} =>
{
  const { compiler, ...integrities } = key;

  return {
    compiler: compiler,
    integrities: integrities,
    folderPath: compilers.getFolderPath(key),
  };
};

// The archives of a toolchain a command needs: the build part, or the whole release with the proof kit.
export type NeededArchives = 'build' | 'release';

const toLockedRelease = (toolchain: LockedCompilerToolchain): BellResult<LockedRelease> =>
{
  return toolchain.proofKitIntegrity === null
    ? { success: false, error: buildProofKitNotLockedError(toolchain.compiler) }
    : { success: true, value: { ...toolchain, proofKitIntegrity: toolchain.proofKitIntegrity } };
};

// The key the store finds them by; proof-kit-not-found where the lockfile locks no proof kit, which no download mends.
export const toArchivesKey = (
  toolchain: LockedCompilerToolchain,
  archives: NeededArchives,
): BellResult<LockedBuild | LockedRelease> =>
{
  switch (archives)
  {
    case 'build':
      return { success: true, value: toLockedBuild(toolchain) };
    case 'release':
      return toLockedRelease(toolchain);
  }
};

// What an error calls each archive of the key the store lacks, for a run that downloads none.
export const findMissingArchiveTexts = async (
  compilers: CompilerStore,
  key: LockedBuild | LockedRelease,
): Promise<string[]> =>
{
  // The folder of a release holds its build part too.
  if (await compilers.has(key))
  {
    return [];
  }

  const buildText = formatArchiveText('build', key.compiler);

  if (key.proofKitIntegrity === null)
  {
    return [buildText];
  }

  const proofKitText = formatArchiveText('proof-kit', key.compiler);

  return await compilers.has(toLockedBuild(key)) ? [proofKitText] : [buildText, proofKitText];
};

// Enough to build a project. What the store holds is taken without a request, here and in installProofToolchain: its
// folder names the hashes of the archives alone, so the locked compilerIntegrity is then not compared.
export const installBuildToolchain = async (
  params: ToolchainInstallParams,
): Promise<BellResult<BuildToolchainInstall>> =>
{
  const build = toLockedBuild(params.toolchain);
  const toolchain = toInstalledToolchain(params.compilers, build);

  if (await params.compilers.has(build))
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
  const release = toLockedRelease(params.toolchain);

  return release.success && await params.compilers.has(release.value)
    ? { success: true, value: { toolchain: toInstalledToolchain(params.compilers, release.value) } }
    : installBuildToolchain(params);
};

// The whole release, which a proof needs. Both archives are compared with the list before either is downloaded, and a
// failure of the proof kit leaves the build part in the store.
export const installProofToolchain = async (
  params: ToolchainInstallParams,
): Promise<BellResult<ProofToolchainInstall>> =>
{
  const lockedRelease = toLockedRelease(params.toolchain);

  if (!lockedRelease.success)
  {
    return lockedRelease;
  }

  const release = lockedRelease.value;
  const toolchain = toInstalledToolchain(params.compilers, release);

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

export type StoreInstallResult = {
  // As the lockfile of a project holds it, for the target the command names.
  toolchain: LockedCompilerToolchain;
  // false when the store already held the toolchain.
  installed: boolean;
  // null where the command asked for no proof kit; installed as for the toolchain.
  proofKit: { installed: boolean; } | null;
};

// For a command whose work is to bring the toolchain, with what of it was downloaded.
export const installIntoStore = async (params: {
  context: Omit<ToolchainInstallParams, 'toolchain'>;
  toolchain: LockedCompilerToolchain;
  isProofKitWanted: boolean;
}): Promise<BellResult<StoreInstallResult>> =>
{
  const source = {
    compilers: params.context.compilers,
    registry: params.context.registry,
    report: params.context.report,
    toolchain: params.toolchain,
  };

  if (!params.isProofKitWanted)
  {
    const build = await installBuildToolchain(source);

    if (!build.success)
    {
      return build;
    }

    return {
      success: true,
      value: { toolchain: params.toolchain, installed: build.value.isBuildDownloaded, proofKit: null },
    };
  }

  const release = await installProofToolchain(source);

  if (!release.success)
  {
    return release;
  }

  return {
    success: true,
    value: {
      toolchain: params.toolchain,
      installed: release.value.isBuildDownloaded,
      proofKit: { installed: release.value.isProofKitDownloaded },
    },
  };
};
