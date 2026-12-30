import type { RegistryClient } from '@rattlebell/contract/client';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type {
  CompilerArchive,
  CompilerArchiveKind,
  ImportedToolchain,
  ListedArchive,
  ListedToolchain,
} from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { InstalledProofToolchain, InstalledToolchain } from '@rattlebell/proof-system/proof-system';

import type { ReportCommandEvent } from '../command.ts';
import type { CompilerStore, LockedArchives, LockedBuild, LockedRelease } from '../lib/compiler-store.ts';
import type { ArchiveSource } from '../lib/unpacked-archive-store.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';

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
import { downloadCompilerArchive } from './compiler-download.ts';

export type ToolchainRegistry = Pick<RegistryClient, 'fetchCompilerArchive'> & {
  toolchains: Pick<RegistryClient['toolchains'], 'getToolchainList'>;
};

type ToolchainSource = {
  compilers: CompilerStore;
  registry: ToolchainRegistry;
  report: ReportCommandEvent;
};

export type ToolchainInstallParams<TKey extends LockedArchives> = ToolchainSource & {
  key: TKey;
  // A command that already chose a release from the list uses the same answer to download it.
  loadToolchains?: LoadToolchains;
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

export const buildProofKitNotLockedError = (compiler: CompilerIdentity): BellError =>
{
  return {
    code: 'proof-kit-not-found',
    message: `${LOCKFILE_FILE_NAME} locks no proof kit for ${
      formatCompilerText(compiler)
    }, and this command needs one.`,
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

export const readRegistryToolchains = async (registry: ToolchainRegistry): Promise<BellResult<ListedToolchain[]>> =>
{
  const list = await registry.toolchains.getToolchainList({});

  return list.success ? { success: true, value: list.value.toolchains } : list;
};

// The entry of the registry for the locked compiler, whose build archive and executable are the locked ones.
const loadListedToolchain = async (
  params: ToolchainInstallParams<LockedArchives>,
): Promise<BellResult<ImportedToolchain>> =>
{
  const list = await (params.loadToolchains?.() ?? readRegistryToolchains(params.registry));

  if (!list.success)
  {
    return list;
  }

  const listed = findListedToolchain(list.value, params.key);

  if (!listed.success)
  {
    return listed;
  }

  return listed.value === null
    ? { success: false, error: buildToolchainNotListedError(params.key.compiler, list.value) }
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

// The same activities go to a live line and to logs. Leave a small archive at one line and
// space updates at least one twentieth of the transfer apart, except for a resume and the end.
const MIN_DOWNLOAD_STEP_BYTES = 1_000_000;
const MAX_DOWNLOAD_STEPS = 20;

const downloadArchive = async (
  params: Pick<ToolchainSource, 'registry' | 'report'> & {
    archive: CompilerArchive;
    sizeBytes: number;
    folderPath: string;
    addToStore: (source: ArchiveSource) => Promise<BellResult<{ folderPath: string; }>>;
  },
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const archiveText = formatArchiveText(params.archive.kind, params.archive.compiler);
  const total = params.sizeBytes;
  const step = Math.max(MIN_DOWNLOAD_STEP_BYTES, Math.ceil(total / MAX_DOWNLOAD_STEPS));
  const counted = total > step;
  let next = 0;
  const reportBytes = (done: number): void =>
  {
    if (!counted || (done < next && done !== total))
    {
      return;
    }

    params.report({
      kind: 'activity',
      label: `Downloading ${archiveText}`,
      progress: { done: done, total: total, unit: 'bytes' },
    });
    next = done + step;

    if (done === total)
    {
      params.report({ kind: 'activity', label: `Checking and unpacking ${archiveText}`, progress: null });
    }
  };

  if (counted)
  {
    reportBytes(0);
  }
  else
  {
    params.report({ kind: 'activity', label: `Downloading and unpacking ${archiveText}`, progress: null });
  }

  return downloadCompilerArchive({
    fileText: archiveText,
    folderPath: params.folderPath,
    onProgress: reportBytes,
    onResume: (offset) =>
    {
      params.report({
        kind: 'activity',
        label: `Resuming the download of ${archiveText} at ${formatByteSize(offset)}`,
        progress: null,
      });
      next = offset;
      reportBytes(offset);
    },
    sizeBytes: params.sizeBytes,
    fetch: (offset) => params.registry.fetchCompilerArchive(params.archive, offset),
    addToStore: params.addToStore,
  });
};

const downloadBuildPart = async (
  params: ToolchainInstallParams<LockedBuild>,
  listed: ImportedToolchain,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  return downloadArchive({
    registry: params.registry,
    report: params.report,
    archive: { compiler: params.key.compiler, kind: 'build', integrity: params.key.buildIntegrity },
    sizeBytes: listed.archives.build.sizeBytes,
    folderPath: params.compilers.getFolderPath(params.key),
    addToStore: (source) =>
    {
      return params.compilers.addBuild({
        ...source,
        key: params.key,
        expectedSizeBytes: listed.archives.build.sizeBytes,
      });
    },
  });
};

const downloadProofKit = async (
  params: ToolchainInstallParams<LockedRelease>,
  listedProofKit: ListedArchive,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const proofKitText = formatArchiveText('proof-kit', params.key.compiler);
  params.report({
    kind: 'notice',
    text: `This command needs ${proofKitText}, which is not in the store yet: bell downloads ${
      formatByteSize(listedProofKit.sizeBytes)
    }.`,
  });

  return downloadArchive({
    registry: params.registry,
    report: params.report,
    archive: { compiler: params.key.compiler, kind: 'proof-kit', integrity: params.key.proofKitIntegrity },
    sizeBytes: listedProofKit.sizeBytes,
    folderPath: params.compilers.getFolderPath(params.key),
    addToStore: (source) =>
    {
      return params.compilers.addProofKit({
        ...source,
        key: params.key,
        expectedSizeBytes: listedProofKit.sizeBytes,
      });
    },
  });
};

const toInstalledToolchain = <TKey extends LockedArchives>(compilers: CompilerStore, key: TKey): {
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

// null where the lockfile locks no proof kit.
export const findLockedRelease = (toolchain: LockedCompilerToolchain): LockedRelease | null =>
{
  return toolchain.proofKitIntegrity === null
    ? null
    : { ...toolchain, proofKitIntegrity: toolchain.proofKitIntegrity };
};

// proof-kit-not-found where the lockfile locks no proof kit, which no download mends.
export const toLockedRelease = (toolchain: LockedCompilerToolchain): BellResult<LockedRelease> =>
{
  const release = findLockedRelease(toolchain);

  return release === null
    ? { success: false, error: buildProofKitNotLockedError(toolchain.compiler) }
    : { success: true, value: release };
};

export const findMissingArchiveKinds = async (
  compilers: CompilerStore,
  key: LockedArchives,
): Promise<CompilerArchiveKind[]> =>
{
  // The folder of a release holds its build part too.
  if (await compilers.has(key))
  {
    return [];
  }

  if (key.proofKitIntegrity === null)
  {
    return ['build'];
  }

  return await compilers.has(toLockedBuild(key)) ? ['proof-kit'] : ['build', 'proof-kit'];
};

// What an error calls each archive of the key the store lacks, for a run that downloads none.
export const findMissingArchiveTexts = async (compilers: CompilerStore, key: LockedArchives): Promise<string[]> =>
{
  return (await findMissingArchiveKinds(compilers, key)).map((kind) => formatArchiveText(kind, key.compiler));
};

// Enough to build a project. What the store holds is taken without a request, here and in installProofToolchain: its
// folder names the hashes of the archives alone, so the locked compilerIntegrity is then not compared.
export const installBuildToolchain = async (
  params: ToolchainInstallParams<LockedBuild>,
): Promise<BellResult<BuildToolchainInstall>> =>
{
  const toolchain = toInstalledToolchain(params.compilers, params.key);

  if (await params.compilers.has(params.key))
  {
    return { success: true, value: { toolchain: toolchain, isBuildDownloaded: false } };
  }

  const listed = await loadListedToolchain(params);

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

// The whole release, for a command that needs the proof kit. Both archives are compared with the list before either is
// downloaded, and a failure of the proof kit leaves the build part in the store.
export const installProofToolchain = async (
  params: ToolchainInstallParams<LockedRelease>,
): Promise<BellResult<ProofToolchainInstall>> =>
{
  const toolchain = toInstalledToolchain(params.compilers, params.key);

  if (await params.compilers.has(params.key))
  {
    return {
      success: true,
      value: { toolchain: toolchain, isBuildDownloaded: false, isProofKitDownloaded: false },
    };
  }

  const listed = await loadListedToolchain(params);

  if (!listed.success)
  {
    return listed;
  }

  const listedProofKit = getListedProofKit(listed.value, params.key);

  if (!listedProofKit.success)
  {
    return listedProofKit;
  }

  const build = toLockedBuild(params.key);
  const isBuildInStore = await params.compilers.has(build);

  if (!isBuildInStore)
  {
    const buildDownloaded = await downloadBuildPart({ ...params, key: build }, listed.value);

    if (!buildDownloaded.success)
    {
      return buildDownloaded;
    }
  }

  const proofKitDownloaded = await downloadProofKit(params, listedProofKit.value);

  if (!proofKitDownloaded.success)
  {
    return proofKitDownloaded;
  }

  return {
    success: true,
    value: { toolchain: toolchain, isBuildDownloaded: !isBuildInStore, isProofKitDownloaded: true },
  };
};

// The whole release where the store holds it, since its proof kit lets the formatter format more, else the build part
// alone, because no format is worth the download of a proof kit, which is several gigabytes.
export const findFormatArchives = async (
  compilers: CompilerStore,
  toolchain: LockedCompilerToolchain,
): Promise<LockedArchives> =>
{
  const release = findLockedRelease(toolchain);

  return release !== null && await compilers.has(release) ? release : toLockedBuild(toolchain);
};

type ArchivesInstall = BuildToolchainInstall & {
  // null where the key names no proof kit; false when the store held it already.
  isProofKitDownloaded: boolean | null;
};

// For a command that takes either kind of key.
export const installArchives = async (
  params: ToolchainInstallParams<LockedArchives>,
): Promise<BellResult<ArchivesInstall>> =>
{
  if (params.key.proofKitIntegrity !== null)
  {
    return installProofToolchain({ ...params, key: params.key });
  }

  const build = await installBuildToolchain({ ...params, key: params.key });

  return build.success
    ? { success: true, value: { ...build.value, isProofKitDownloaded: null } }
    : build;
};

type StoreInstall = {
  // false when the store already held the toolchain.
  installed: boolean;
  // null where the command asked for no proof kit, or the lockfile locks none; installed as for the toolchain.
  proofKit: { installed: boolean; } | null;
};

export type StoreInstallResult = StoreInstall & {
  // As the lockfile of a project holds it, for the target the command names, so with its proof kit also where the
  // command asked for none.
  toolchain: LockedCompilerToolchain;
};

// For a command whose work is to bring the toolchain, with what of it was downloaded.
export const installIntoStore = async (
  context: ToolchainSource,
  key: LockedArchives,
  loadToolchains: LoadToolchains = () => readRegistryToolchains(context.registry),
): Promise<BellResult<StoreInstall>> =>
{
  const held = await context.compilers.hold(key.compiler);

  if (!held.success)
  {
    return held;
  }

  const installed = await installArchives({
    compilers: context.compilers,
    registry: context.registry,
    report: context.report,
    key: key,
    loadToolchains: loadToolchains,
  });

  if (!installed.success)
  {
    return installed;
  }

  const { isBuildDownloaded, isProofKitDownloaded } = installed.value;

  return {
    success: true,
    value: {
      installed: isBuildDownloaded,
      proofKit: isProofKitDownloaded === null ? null : { installed: isProofKitDownloaded },
    },
  };
};
