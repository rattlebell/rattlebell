import type { Readable } from 'node:stream';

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
import type { Integrity } from '@rattlebell/contract/versions';
import type { InstalledProofToolchain, InstalledToolchain } from '@rattlebell/proof-system/proof-system';

import type { ReportCommandEvent } from '../command.ts';
import type { CompilerStore, LockedRelease } from '../lib/compiler-store.ts';

import { toArchiveStream } from '@rattlebell/archive/archive-stream';
import {
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerPin,
  formatCompilerText,
  isSameCompiler,
} from '@rattlebell/contract/compilers';
import { findNewestInstallableToolchain } from '@rattlebell/contract/listed-toolchains';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { toLockedBuild } from '../lib/compiler-store.ts';

export type ToolchainRegistry = Pick<RegistryClient, 'fetchCompilerArchive'> & {
  toolchains: Pick<RegistryClient['toolchains'], 'getToolchainList'>;
};

type ToolchainInstallParams = {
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

const archiveNames: Record<CompilerArchiveKind, string> = {
  'build': 'toolchain',
  'proof-kit': 'proof kit',
};

const formatArchiveText = (kind: CompilerArchiveKind, compiler: CompilerIdentity): string =>
{
  return `the ${archiveNames[kind]} of ${formatCompilerText(compiler)}`;
};

const buildToolchainNotListedError = (compiler: CompilerIdentity, listed: ListedToolchain[]): BellError =>
{
  const newest = findNewestInstallableToolchain(listed, compiler.target)?.compiler ?? null;
  const message = `The registry lists no toolchain of ${
    formatCompilerText(compiler)
  } at the commit ${compiler.commit} for ${compiler.target}, which ${LOCKFILE_FILE_NAME} locks.`;

  if (newest === null || newest.distribution !== DEFAULT_COMPILER_DISTRIBUTION)
  {
    return {
      code: 'toolchain-not-found',
      message: message,
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    };
  }

  const newestPin = formatCompilerPin({ distribution: newest.distribution, name: newest.version });

  return {
    code: 'toolchain-not-found',
    message: message,
    fix:
      `Install the newest toolchain with \`bell toolchain install ${newestPin}\`, or pick another from \`bell toolchain ls\`.`,
  };
};

// null when the registry lists the archive the lockfile locks.
const findIntegrityMismatchError = (params: {
  locked: CompilerArchive;
  listedIntegrity: Integrity;
}): BellError | null =>
{
  if (params.locked.integrity === params.listedIntegrity)
  {
    return null;
  }

  return {
    code: 'integrity-mismatch',
    message: `${LOCKFILE_FILE_NAME} locks ${
      formatArchiveText(params.locked.kind, params.locked.compiler)
    } with the integrity ${params.locked.integrity}, but the registry lists ${params.listedIntegrity}.`,
    fix:
      `Check where ${LOCKFILE_FILE_NAME} got its integrity; remove its toolchain entry only once you trust the registry, then run the command again.`,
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

// The entry of the registry for the locked compiler, whose build archive is the locked one.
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

  const listed = list.value.toolchains
    .filter((toolchain) => toolchain.kind === 'imported')
    .find((toolchain) => isSameCompiler(toolchain.compiler, locked.compiler));

  if (listed === undefined)
  {
    return { success: false, error: buildToolchainNotListedError(locked.compiler, list.value.toolchains) };
  }

  const mismatch = findIntegrityMismatchError({
    locked: { compiler: locked.compiler, kind: 'build', integrity: locked.buildIntegrity },
    listedIntegrity: listed.archives.build.integrity,
  });

  return mismatch === null ? { success: true, value: listed } : { success: false, error: mismatch };
};

const getListedProofKit = (listed: ImportedToolchain, locked: LockedRelease): BellResult<ListedArchive> =>
{
  if (listed.archives.proofKit === null)
  {
    return { success: false, error: buildProofKitNotListedError(locked.compiler) };
  }

  const mismatch = findIntegrityMismatchError({
    locked: { compiler: locked.compiler, kind: 'proof-kit', integrity: locked.proofKitIntegrity },
    listedIntegrity: listed.archives.proofKit.integrity,
  });

  return mismatch === null
    ? { success: true, value: listed.archives.proofKit }
    : { success: false, error: mismatch };
};

const fetchArchiveStream = async (
  params: Pick<ToolchainInstallParams, 'registry' | 'report'>,
  archive: CompilerArchive,
): Promise<BellResult<Readable>> =>
{
  const archiveText = formatArchiveText(archive.kind, archive.compiler);
  params.report({ kind: 'activity', label: `Downloading and unpacking ${archiveText}`, progress: null });

  const answer = await params.registry.fetchCompilerArchive(archive);

  if (!answer.success)
  {
    return answer;
  }

  return toArchiveStream({ response: answer.value, archiveText: archiveText });
};

const downloadBuildPart = async (
  params: ToolchainInstallParams,
  listed: ImportedToolchain,
): Promise<BellResult<null>> =>
{
  const build = toLockedBuild(params.toolchain);
  const archive = await fetchArchiveStream(params, {
    compiler: build.compiler,
    kind: 'build',
    integrity: build.buildIntegrity,
  });

  if (!archive.success)
  {
    return archive;
  }

  const added = await params.compilers.addBuild({
    key: build,
    archive: archive.value,
    expectedSizeBytes: listed.archives.build.sizeBytes,
  });

  return added.success ? { success: true, value: null } : added;
};

const downloadProofKit = async (
  params: ToolchainInstallParams & {
    release: LockedRelease;
    listedProofKit: ListedArchive;
  },
): Promise<BellResult<null>> =>
{
  const proofKitText = formatArchiveText('proof-kit', params.release.compiler);
  params.report({
    kind: 'notice',
    text:
      `A proof needs ${proofKitText}, which is not in the store yet: bell downloads ${params.listedProofKit.sizeBytes} bytes.`,
  });

  const archive = await fetchArchiveStream(params, {
    compiler: params.release.compiler,
    kind: 'proof-kit',
    integrity: params.release.proofKitIntegrity,
  });

  if (!archive.success)
  {
    return archive;
  }

  const added = await params.compilers.addProofKit({
    key: params.release,
    archive: archive.value,
    expectedSizeBytes: params.listedProofKit.sizeBytes,
  });

  return added.success ? { success: true, value: null } : added;
};

const toInstalledToolchain = (compilers: CompilerStore, toolchain: LockedCompilerToolchain): InstalledToolchain =>
{
  const build = toLockedBuild(toolchain);

  return {
    compiler: build.compiler,
    integrities: {
      compilerIntegrity: build.compilerIntegrity,
      buildIntegrity: build.buildIntegrity,
      proofKitIntegrity: build.proofKitIntegrity,
    },
    buildFolderPath: compilers.getFolderPath(build),
  };
};

const toInstalledProofToolchain = (compilers: CompilerStore, release: LockedRelease): InstalledProofToolchain =>
{
  const releaseFolderPath = compilers.getFolderPath(release);

  return {
    compiler: release.compiler,
    integrities: {
      compilerIntegrity: release.compilerIntegrity,
      buildIntegrity: release.buildIntegrity,
      proofKitIntegrity: release.proofKitIntegrity,
    },
    // The folder of a release holds its build part too, and the proof system takes both from one folder.
    buildFolderPath: releaseFolderPath,
    proofKitFolderPath: releaseFolderPath,
  };
};

// Enough to build a project. What the store holds is taken without a request.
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
