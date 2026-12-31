import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { join } from 'node:path';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME, projectManifestSchema } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { Block, NextStep, RichText } from '../output/blocks.ts';
import type { ReleaseAgeFixes } from '../resolve/resolve.ts';
import type { ScaffoldFile } from '../scaffold/project-scaffold.ts';

import { loadEntryStats } from '../lib/file-system.ts';
import { createPackageFile } from '../lib/package-files.ts';
import { createManifest, loadManifest } from '../lib/project.ts';
import { buildNext, buildStatus, parseProse } from '../output/blocks.ts';
import { listWaitingFixBlocks, listYoungFixBlocks } from '../output/install-report.ts';
import { buildDefaultManifestFields } from '../resolve/new-manifest.ts';
import { GITIGNORE_PATH } from '../scaffold/project-scaffold.ts';
import { installProject, planFrozenInstall } from './install.ts';
import { emptyReleaseAgeFixes, getReleaseAgeFixes } from './published-program.ts';
import { buildRunToolchainLoader, loadNewProjectPin } from './toolchain-entry.ts';

type CreatedProjectPinned = {
  rattle: CompilerPin;
  // Whether the registry lists the pinned release with a proof kit.
  hasProofKit: boolean;
  pinError: null;
};

type CreatedProjectUnpinned = {
  rattle: null;
  hasProofKit: false;
  // Why the registry named no release.
  pinError: BellError;
};

// Each path relative to the folder of the project.
type CreatedProjectFiles = {
  written: string[];
  // What stood there and stays as it was.
  kept: string[];
};

// The fixes are those of its install, none where that failed.
export type CreatedProject = ReleaseAgeFixes & {
  folderPath: string;
  manifestPath: string;
  name: PackageName;
  version: Version;
  root: string;
  files: CreatedProjectFiles;
  // Why the install failed, which the project then still needs; null where it did not.
  installError: BellError | null;
} & (CreatedProjectPinned | CreatedProjectUnpinned);

// The registry names the pin, and a key left out takes its default.
export type NewProjectFields =
  & Pick<ProjectManifest, 'name' | 'root'>
  & Partial<Omit<ProjectManifest, 'rattle'>>;

// Of a package that no file describes yet.
export const buildNewProjectFields = (name: PackageName, rootFilePath: string): NewProjectFields =>
{
  return { name: name, ...buildDefaultManifestFields(name), license: 'MIT', root: rootFilePath };
};

const buildManifestExistsError = (folderPath: string): BellError =>
{
  const manifestPath = join(folderPath, MANIFEST_FILE_NAME);

  return {
    code: 'manifest-exists',
    message: `${manifestPath} already exists.`,
    fix: `Edit the existing ${manifestPath}, or delete it first if a fresh manifest is wanted.`,
  };
};

// Any file at the path counts, also one that does not parse, so no command overwrites one.
export const findManifestExistsError = async (folderPath: string): Promise<BellError | null> =>
{
  const existing = await loadManifest(folderPath);

  return !existing.success && existing.error.code === 'manifest-not-found'
    ? null
    : buildManifestExistsError(folderPath);
};

const createScaffoldFiles = async (
  folderPath: string,
  scaffoldFiles: ScaffoldFile[],
): Promise<BellResult<CreatedProjectFiles>> =>
{
  const files: CreatedProjectFiles = { written: [], kept: [] };

  for (const scaffoldFile of scaffoldFiles)
  {
    const created = await createPackageFile({ packageFolderPath: folderPath, ...scaffoldFile });

    if (!created.success)
    {
      return created;
    }

    switch (created.value.kind)
    {
      case 'created':
        files.written.push(scaffoldFile.path);
        break;
      case 'exists':
        files.kept.push(scaffoldFile.path);
        break;
      case 'linked':
        files.kept.push(created.value.linkedPath);
        break;
    }
  }

  return { success: true, value: files };
};

// A link at the path counts too. False where the file system does not say, whose fault the install names.
const hasLockfile = async (folderPath: string): Promise<boolean> =>
{
  const stats = await loadEntryStats(join(folderPath, LOCKFILE_FILE_NAME));

  return stats.success && stats.value !== null;
};

// Makes the folder a project: the files of the scaffold, the manifest, and the lockfile. The manifest comes after the
// files, so that a run whose write failed can run again.
export const createProject = async (params: {
  context: CommandContext;
  folderPath: string;
  fields: NewProjectFields;
  // None for a folder that has sources.
  scaffoldFiles: ScaffoldFile[];
}): Promise<BellResult<CreatedProject>> =>
{
  const loadToolchains = buildRunToolchainLoader(params.context);
  const newPin = await loadNewProjectPin(loadToolchains);
  // A person may have written the file while the registry answered.
  const existsError = await findManifestExistsError(params.folderPath);

  if (existsError !== null)
  {
    return { success: false, error: existsError };
  }

  const files = await createScaffoldFiles(params.folderPath, params.scaffoldFiles);

  if (!files.success)
  {
    return files;
  }

  const manifest = projectManifestSchema.parse({
    ...params.fields,
    rattle: newPin.success ? newPin.value.pin : null,
  });
  const createdManifest = await createManifest({ folderPath: params.folderPath, manifest: manifest });

  if (!createdManifest.success)
  {
    return createdManifest;
  }

  if (createdManifest.value === 'exists')
  {
    return { success: false, error: buildManifestExistsError(params.folderPath) };
  }

  const isLockfileKept = await hasLockfile(params.folderPath);
  const installed = await installProject({
    context: params.context,
    projectFolderPath: params.folderPath,
    loadToolchains: loadToolchains,
    buildDraft: (draft) => draft,
    // A lockfile that stands there is never rewritten. Without one the install resolves also in CI, whose freeze guards
    // a lockfile.
    planInstall: async (inputs, resolveInstall) =>
    {
      return isLockfileKept || inputs.lockfile !== null
        ? planFrozenInstall(inputs)
        : resolveInstall({ released: new Set(), young: { kind: 'wait' } });
    },
  });
  const isLockfileWritten = !isLockfileKept && await hasLockfile(params.folderPath);
  const releaseAgeFixes = installed.success ? getReleaseAgeFixes(installed.value.report) : emptyReleaseAgeFixes;
  const project = {
    ...releaseAgeFixes,
    folderPath: params.folderPath,
    manifestPath: join(params.folderPath, MANIFEST_FILE_NAME),
    name: manifest.name,
    version: manifest.version,
    root: manifest.root,
    files: {
      written: [...files.value.written, MANIFEST_FILE_NAME, ...(isLockfileWritten ? [LOCKFILE_FILE_NAME] : [])],
      kept: [...files.value.kept, ...(isLockfileKept ? [LOCKFILE_FILE_NAME] : [])],
    },
    installError: installed.success ? null : installed.error,
  };

  return {
    success: true,
    value: newPin.success
      ? { ...project, rattle: newPin.value.pin, hasProofKit: newPin.value.hasProofKit, pinError: null }
      : { ...project, rattle: null, hasProofKit: false, pinError: newPin.error },
  };
};

const listFileLines = (files: CreatedProjectFiles): string[] =>
{
  const writtenLine = `Wrote ${files.written.join(', ')}`;

  return files.kept.length === 0 ? [writtenLine] : [writtenLine, `Left unchanged ${files.kept.join(', ')}`];
};

const isPinWithoutProofKit = (project: CreatedProject): boolean =>
{
  return project.rattle !== null && !project.hasProofKit;
};

const listInstallSteps = (installError: BellError | null): NextStep[] =>
{
  if (installError === null)
  {
    return [];
  }

  const command = installError.code === 'lockfile-frozen' ? 'install --no-frozen-lockfile' : 'install';

  return [{ command: command, text: 'finish the install' }];
};

const listNextSteps = (project: CreatedProject): NextStep[] =>
{
  const pinSteps = project.pinError === null ? [] : [{ command: 'toolchain install', text: 'pin the compiler' }];
  const workSteps = isPinWithoutProofKit(project)
    ? [{ command: 'build', text: 'build the project' }]
    : [
      { command: 'check', text: 'prove the project and get the verdict' },
      { command: 'prove', text: 'show the open goals while you work' },
    ];

  return [
    ...listInstallSteps(project.installError),
    ...pinSteps,
    ...workSteps,
    { command: 'add <name>', text: 'add a dependency' },
  ];
};

type FurtherOutput = {
  // Below the files.
  lines: RichText[];
  // Below the project, before what it still needs.
  blocks: Block[];
};

export const listCreatedProjectBlocks = (project: CreatedProject, further: FurtherOutput): Block[] =>
{
  const compilerLines = project.rattle === null ? [] : [`Compiler ${project.rattle}`];
  const blocks: Block[] = [
    buildStatus({
      state: 'done',
      title: `Created the project ${formatPackageDisplayName(project.name)} ${project.version}`,
      lines: [...compilerLines, ...listFileLines(project.files), ...further.lines],
    }),
    ...further.blocks,
    ...listWaitingFixBlocks(project.waitingFixes),
    ...listYoungFixBlocks(project.youngFixes),
  ];

  if (project.files.kept.includes(GITIGNORE_PATH))
  {
    blocks.push(buildStatus({
      state: 'attention',
      title: `Your ${GITIGNORE_PATH} stays as it was`,
      lines: [parseProse('Add `.rattlebell/` to it unless it stands there: bell keeps its own files in that folder')],
    }));
  }

  if (project.pinError !== null)
  {
    blocks.push(buildStatus({
      state: 'attention',
      title: 'It pins no Rattle compiler yet',
      lines: [project.pinError.message, parseProse('Run `bell toolchain install` later to set the pin')],
    }));
  }

  if (isPinWithoutProofKit(project))
  {
    blocks.push(buildStatus({
      state: 'attention',
      title: 'The compiler it pins cannot prove yet',
      lines: [
        'The registry lists no proof kit for it, so it builds the project and proves nothing',
        parseProse(
          'Once `bell toolchain ls` shows one, run `bell toolchain install`, which locks it, then `bell check`',
        ),
      ],
    }));
  }

  if (project.installError !== null)
  {
    // The fix of a frozen lockfile is an install itself.
    const finishLines = project.installError.code === 'lockfile-frozen'
      ? []
      : [parseProse('Run `bell install` then to finish it')];

    blocks.push(buildStatus({
      state: 'attention',
      title: 'The install did not finish',
      lines: [parseProse(project.installError.message), parseProse(project.installError.fix), ...finishLines],
    }));
  }

  return [...blocks, buildNext(...listNextSteps(project))];
};
