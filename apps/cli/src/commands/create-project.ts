import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME, projectManifestSchema } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { Block, NextStep, RichText } from '../output/blocks.ts';
import type { ScaffoldFile } from '../scaffold/project-scaffold.ts';

import { ABSENT_SYSTEM_CODES, attemptFileSystemCallTolerating } from '../lib/file-system.ts';
import { createPackageFile } from '../lib/package-files.ts';
import { createManifest, loadManifest } from '../lib/project.ts';
import { buildNext, buildStatus, parseProse } from '../output/blocks.ts';
import { buildProjectScaffold, GITIGNORE_PATH } from '../scaffold/project-scaffold.ts';
import { installProject } from './install.ts';
import { buildRunToolchainLoader, loadNewestPin } from './toolchain-entry.ts';

type ProjectSourcesPresent = {
  kind: 'present';
  rootFilePath: string;
};

// The scaffold brings them.
type ProjectSourcesMissing = {
  kind: 'missing';
  crateKind: ProofCrate['kind'];
};

export type ProjectSources = ProjectSourcesPresent | ProjectSourcesMissing;

type CreatedProjectPinned = {
  rattle: CompilerPin;
  pinError: null;
};

type CreatedProjectUnpinned = {
  rattle: null;
  // Why the registry named no release.
  pinError: BellError;
};

// Each path relative to the folder of the project.
type CreatedProjectFiles = {
  written: string[];
  // What stood there and stays as it was.
  kept: string[];
};

export type CreatedProject = {
  folderPath: string;
  manifestPath: string;
  name: PackageName;
  version: Version;
  root: string;
  files: CreatedProjectFiles;
  // Why the install failed, which the project then still needs; null where it did not.
  installError: BellError | null;
} & (CreatedProjectPinned | CreatedProjectUnpinned);

const buildManifestExistsError = (folderPath: string): BellError =>
{
  const manifestPath = join(folderPath, MANIFEST_FILE_NAME);

  return {
    code: 'manifest-exists',
    message: `${manifestPath} already exists.`,
    fix:
      `Edit the existing ${manifestPath} instead of running bell init, or delete it first if a fresh manifest is wanted.`,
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
      case 'linked':
        files.kept.push(scaffoldFile.path);
        break;
    }
  }

  return { success: true, value: files };
};

type PlannedSources = {
  rootFilePath: string;
  // The root file last: a run that ended before it finds no sources in the folder, so the next one writes the rest.
  scaffoldFiles: ScaffoldFile[];
};

const planSources = (name: PackageName, sources: ProjectSources): PlannedSources =>
{
  switch (sources.kind)
  {
    case 'present':
      return { rootFilePath: sources.rootFilePath, scaffoldFiles: [] };
    case 'missing':
    {
      const { rootFile, otherFiles } = buildProjectScaffold({ name: name, kind: sources.crateKind });

      return { rootFilePath: rootFile.path, scaffoldFiles: [...otherFiles, rootFile] };
    }
  }
};

// Null for a missing lockfile and for one that cannot be read, whose fault the install names.
const loadLockfileText = async (folderPath: string): Promise<string | null> =>
{
  const lockfilePath = join(folderPath, LOCKFILE_FILE_NAME);
  const text = await attemptFileSystemCallTolerating({
    action: 'read',
    path: lockfilePath,
    toleratedSystemCodes: ABSENT_SYSTEM_CODES,
    call: () => readFile(lockfilePath, 'utf8'),
  });

  return text.success ? text.value : null;
};

const listLockfileChange = (previousText: string | null, text: string | null): CreatedProjectFiles =>
{
  if (text === null)
  {
    return { written: [], kept: [] };
  }

  return text === previousText
    ? { written: [], kept: [LOCKFILE_FILE_NAME] }
    : { written: [LOCKFILE_FILE_NAME], kept: [] };
};

// Makes the folder a project: the files of the scaffold where it has no sources, the manifest, and the lockfile. The
// manifest comes after the files, so that a run whose write failed can run again.
export const createProject = async (params: {
  context: CommandContext;
  folderPath: string;
  name: PackageName;
  sources: ProjectSources;
}): Promise<BellResult<CreatedProject>> =>
{
  const loadToolchains = buildRunToolchainLoader(params.context);
  const pin = await loadNewestPin(loadToolchains);
  // A person may have written the file while the registry answered.
  const existsError = await findManifestExistsError(params.folderPath);

  if (existsError !== null)
  {
    return { success: false, error: existsError };
  }

  const { rootFilePath, scaffoldFiles } = planSources(params.name, params.sources);
  const files = await createScaffoldFiles(params.folderPath, scaffoldFiles);

  if (!files.success)
  {
    return files;
  }

  const manifest = projectManifestSchema.parse({
    name: params.name,
    version: '0.1.0',
    description: `The package ${formatPackageDisplayName(params.name)}.`,
    license: 'MIT',
    root: rootFilePath,
    rattle: pin.success ? pin.value : null,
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

  const previousLockfileText = await loadLockfileText(params.folderPath);
  const installed = await installProject({
    context: params.context,
    projectFolderPath: params.folderPath,
    loadToolchains: loadToolchains,
    buildDraft: (draft) => draft,
    // Also in CI, whose freeze guards a lockfile, and a new project has none.
    planInstall: (_, resolveInstall) => resolveInstall(new Set()),
  });
  const lockfileChange = listLockfileChange(previousLockfileText, await loadLockfileText(params.folderPath));
  const project = {
    folderPath: params.folderPath,
    manifestPath: join(params.folderPath, MANIFEST_FILE_NAME),
    name: manifest.name,
    version: manifest.version,
    root: manifest.root,
    files: {
      written: [...files.value.written, MANIFEST_FILE_NAME, ...lockfileChange.written],
      kept: [...files.value.kept, ...lockfileChange.kept],
    },
    installError: installed.success ? null : installed.error,
  };

  return {
    success: true,
    value: pin.success
      ? { ...project, rattle: pin.value, pinError: null }
      : { ...project, rattle: null, pinError: pin.error },
  };
};

const listFileLines = (files: CreatedProjectFiles): string[] =>
{
  const writtenLine = `Wrote ${files.written.join(', ')}`;

  return files.kept.length === 0 ? [writtenLine] : [writtenLine, `Left unchanged ${files.kept.join(', ')}`];
};

const listNextSteps = (project: CreatedProject): NextStep[] =>
{
  const installSteps = project.installError === null ? [] : [{ command: 'install', text: 'write the lockfile' }];
  const pinSteps = project.pinError === null ? [] : [{ command: 'toolchain install', text: 'pin the compiler' }];

  return [
    ...installSteps,
    ...pinSteps,
    { command: 'check', text: 'prove the project and get the verdict' },
    { command: 'prove', text: 'show the open goals while you work' },
    { command: 'add <name>', text: 'add a dependency' },
  ];
};

// The further lines stand below the files.
export const listCreatedProjectBlocks = (project: CreatedProject, furtherLines: RichText[]): Block[] =>
{
  const compilerLines = project.rattle === null ? [] : [`Compiler ${project.rattle}`];
  const blocks = [
    buildStatus({
      state: 'done',
      title: `Created the project ${formatPackageDisplayName(project.name)} ${project.version}`,
      lines: [...compilerLines, ...listFileLines(project.files), ...furtherLines],
    }),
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

  if (project.installError !== null)
  {
    blocks.push(buildStatus({
      state: 'attention',
      title: 'The install did not finish',
      lines: [
        parseProse(project.installError.message),
        parseProse(project.installError.fix),
        parseProse('Run `bell install` then to finish it'),
      ],
    }));
  }

  return [...blocks, buildNext(...listNextSteps(project))];
};
