import type { CompilerIdentity, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CompilerArchiveKind } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { Block } from '../output/blocks.ts';
import type { FetchSelection } from '../resolve/build-target.ts';
import type { FrozenInstall } from './install.ts';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { formatDocumentText, TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { findMissingTarballs, formatTarballText } from '../lib/package-downloads.ts';
import { findProjectFolderPath } from '../lib/project.ts';
import { openRegistryAccess } from '../lib/registry-access.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { listOptionWords } from '../lib/shell-arguments.ts';
import { buildNote, buildStatus, parseProse } from '../output/blocks.ts';
import { formatArchiveText } from '../resolve/toolchain-lock.ts';
import { compilerImage } from '../toolchain/compiler-image.ts';
import { COMPILER_IMAGE_TEXT } from '../toolchain/docker/faults.ts';
import { loadDockerImageState } from '../toolchain/docker/start.ts';
import { getFetchToolchains } from '../toolchain/project-fetch.ts';
import { findMissingArchiveKinds } from '../toolchain/project-toolchain.ts';
import { listUnansweredFetchDocuments } from './fetch.ts';
import { buildRunDocumentLoader, loadFrozenInstall } from './install.ts';

type MissingPart =
  | { kind: 'document'; name: PackageName; }
  | { kind: 'tarball'; name: PackageName; version: Version; }
  | { kind: 'toolchain-list'; }
  | { kind: CompilerArchiveKind; compiler: CompilerIdentity; }
  | { kind: 'image'; reference: string; };

export type ProjectStorage = {
  state: 'ok' | 'problem';
  projectName: PackageName;
  registryPackages: number;
  lockedToolchain: 'none' | 'build' | 'proof-kit';
  isBuildOnly?: true;
  isPackagesOnly?: true;
  asOf: string | null;
  missing: MissingPart[];
  fetchCommand: string | null;
};

// Keep the age of a run already offline. Otherwise read the same store as --offline, even with --no-offline.
const readFromStore = (context: CommandContext): CommandContext =>
{
  return context.offline === null
    ? {
      ...context,
      ...openRegistryAccess({ ...context, storeFolderPath: context.store.rootFolderPath, isOffline: true }),
    }
    : context;
};

const describeLock = (locked: LockedCompilerToolchain | null): ProjectStorage['lockedToolchain'] =>
{
  return locked === null ? 'none' : locked.proofKitIntegrity === null ? 'build' : 'proof-kit';
};

const checkProjectToolchains = async (params: {
  context: CommandContext;
  plan: FrozenInstall['plan'];
  folderPath: string;
  selection: FetchSelection;
  usesDocker: boolean;
}): Promise<BellResult<Pick<ProjectStorage, 'lockedToolchain' | 'missing'>>> =>
{
  const { context, plan } = params;
  const missing: MissingPart[] = [];

  if (params.selection.kind === 'packages')
  {
    return {
      success: true,
      value: { lockedToolchain: describeLock(plan.lockfile.toolchain ?? null), missing: missing },
    };
  }

  const list = await context.registry.toolchains.getToolchainList({});

  if (!list.success)
  {
    if (list.error.code !== 'not-stored')
    {
      return list;
    }

    missing.push({ kind: 'toolchain-list' });
  }

  const selection = getFetchToolchains({
    context: context,
    projectFolderPath: params.folderPath,
    plan: plan,
    target: params.selection.target,
    isBuildOnly: params.selection.isBuildOnly,
  });

  if (!selection.success)
  {
    return selection;
  }

  const { linux, mac } = selection.value;
  const archives = [...(linux === null ? [] : [linux.key]), ...(mac === null ? [] : [toLockedBuild(mac)])];

  for (const archive of archives)
  {
    for (const kind of await findMissingArchiveKinds(context.compilers, archive))
    {
      missing.push({ kind: kind, compiler: archive.compiler });
    }
  }

  if (linux !== null && params.usesDocker)
  {
    const image = await loadDockerImageState({
      context: context,
      commandText: selection.value.commandText,
      folderPath: params.folderPath,
      image: compilerImage.reference,
    });

    if (image.kind === 'unavailable')
    {
      return { success: false, error: image.error };
    }

    if (image.kind === 'missing')
    {
      missing.push({ kind: 'image', reference: compilerImage.reference });
    }
  }

  const locked = linux?.locked ?? mac;

  return {
    success: true,
    value: {
      lockedToolchain: describeLock(locked),
      missing: missing,
    },
  };
};

export const loadProjectStorage = async (params: {
  context: CommandContext;
  selection: FetchSelection;
  usesDocker: boolean;
}): Promise<BellResult<ProjectStorage>> =>
{
  const { context, selection } = params;
  const folder = await findProjectFolderPath(context.cwd);

  if (!folder.success)
  {
    return folder;
  }

  const local = readFromStore(context);
  const frozen = await loadFrozenInstall({
    context: local,
    projectFolderPath: folder.value,
    loadDocument: buildRunDocumentLoader(local),
  });

  if (!frozen.success)
  {
    return frozen;
  }

  const { plan, answered, report } = frozen.value;
  const missing: MissingPart[] = [];

  for (const { name, error } of listUnansweredFetchDocuments(frozen.value))
  {
    if (error.code !== 'not-stored')
    {
      return { success: false, error: error };
    }

    missing.push({ kind: 'document', name: name });
  }

  if (!report.success && report.error.code !== 'not-stored')
  {
    return report;
  }

  for (const { name, version } of await findMissingTarballs(local.store, answered))
  {
    missing.push({ kind: 'tarball', name: name, version: version });
  }

  const toolchains = await checkProjectToolchains({
    context: local,
    plan: plan,
    folderPath: folder.value,
    selection: selection,
    usesDocker: params.usesDocker,
  });

  if (!toolchains.success)
  {
    return toolchains;
  }

  missing.push(...toolchains.value.missing);

  const options = listOptionWords({
    ...(selection.kind === 'packages'
      ? { 'packages-only': true }
      : { 'target': selection.target, 'build-only': selection.isBuildOnly }),
    'registry': findRegistryOption(context),
  });

  return {
    success: true,
    value: {
      state: missing.length === 0 ? 'ok' : 'problem',
      projectName: plan.manifest.name,
      registryPackages: answered.length,
      lockedToolchain: toolchains.value.lockedToolchain,
      ...(selection.kind === 'packages'
        ? { isPackagesOnly: true }
        : selection.isBuildOnly
        ? { isBuildOnly: true }
        : {}),
      asOf: local.offline?.getOldestLoadTime()?.toISOString() ?? null,
      missing: missing,
      fetchCommand: missing.length === 0 ? null : ['bell fetch --no-offline', ...options].join(' '),
    },
  };
};

const formatPart = (part: MissingPart): string =>
{
  switch (part.kind)
  {
    case 'document':
      return formatDocumentText(part.name);
    case 'tarball':
      return formatTarballText(part);
    case 'toolchain-list':
      return TOOLCHAIN_LIST_TEXT;
    case 'build':
    case 'proof-kit':
      return formatArchiveText(part.kind, part.compiler);
    case 'image':
      return COMPILER_IMAGE_TEXT;
  }
};

export const buildStorageBlocks = (project: ProjectStorage, target: CompilerTarget | undefined): Block[] =>
{
  const name = formatPackageDisplayName(project.projectName);
  const files = project.isPackagesOnly === true
    ? 'offline package files'
    : project.isBuildOnly === true || target === 'aarch64-darwin'
    ? 'offline build files'
    : 'offline files';
  const storage = project.fetchCommand === null
    ? buildStatus({ state: 'done', title: `The store holds the ${files} for ${name}` })
    : buildStatus({
      state: 'broken',
      title: `Missing ${files} for ${name}`,
      lines: project.missing.map(formatPart),
      body: [buildNote([{ role: 'input', text: project.fetchCommand }])],
    });

  if (project.isPackagesOnly === true || target === 'aarch64-darwin')
  {
    return [storage];
  }

  if (project.isBuildOnly === true && project.lockedToolchain !== 'none')
  {
    return [storage, buildNote(parseProse('With `--build-only`, this check leaves out the proof kit.'))];
  }

  if (project.lockedToolchain === 'proof-kit')
  {
    return [storage];
  }

  return [
    storage,
    buildStatus({
      state: 'attention',
      title: project.lockedToolchain === 'none'
        ? `${MANIFEST_FILE_NAME} pins no toolchain, so a run offline cannot build, check or prove`
        : `${LOCKFILE_FILE_NAME} locks no proof kit, so a run offline cannot check or prove`,
      lines: [
        parseProse(
          'Run `bell toolchain install` online, then `bell fetch` once the registry lists the release you need.',
        ),
      ],
    }),
  ];
};
