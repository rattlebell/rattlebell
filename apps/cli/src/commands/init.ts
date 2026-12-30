import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { basename, join } from 'node:path';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findNewCrateNameError, parsePackageName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { ImportReport } from '../manifest-import/import-draft.ts';
import type { ProjectScaffold, ScaffoldFile } from '../scaffold/project-scaffold.ts';
import type { CreatedProject, NewProjectFields } from './create-project.ts';

import { buildInvalidArgumentsError } from '../command.ts';
import { findLinkedSourcePath } from '../lib/package-files.ts';
import { loadSourceRootPath } from '../lib/package-sources.ts';
import { loadProject, toProjectRelativePath } from '../lib/project.ts';
import { importManifest } from '../manifest-import/import-manifest.ts';
import { listImportBlocks } from '../output/import-report.ts';
import { formatLeftPackageNotice } from '../resolve/left-package.ts';
import { buildProjectScaffold } from '../scaffold/project-scaffold.ts';
import {
  buildNewProjectFields,
  createProject,
  findManifestExistsError,
  listCreatedProjectBlocks,
} from './create-project.ts';

export type InitResult = CreatedProject & {
  // What --from read and what it left to decide; null without --from.
  imported: ImportReport | null;
};

const findArgumentsError = (isImport: boolean, positionals: string[]): BellError | null =>
{
  const command = { name: 'init', description: commandCatalogue.init };

  if (!isImport && positionals.length > 0)
  {
    return buildInvalidArgumentsError(
      command,
      `bell init takes a file only behind --from, but got: ${positionals.join(' ')}.`,
    );
  }

  return positionals.length > 1
    ? buildInvalidArgumentsError(command, `bell init --from reads one file, but got: ${positionals.join(' ')}.`)
    : null;
};

const buildSourcesLinkedError = (linkPath: string): BellError =>
{
  return {
    code: 'project-folder-linked',
    message: `A link stands at ${linkPath}, and bell reads and writes the sources of a project through no link.`,
    fix:
      `Put the folder or the file itself in the place of the link ${linkPath}, or delete the link, then run the same command again.`,
  };
};

type ProjectDraft = {
  fields: NewProjectFields;
  scaffoldFiles: ScaffoldFile[];
  report: ImportReport | null;
};

// Of a package named after its folder.
const draftFolderProject = async (folderPath: string): Promise<BellResult<ProjectDraft>> =>
{
  const name = parsePackageName(basename(folderPath));

  if (!name.success)
  {
    return {
      success: false,
      error: {
        code: name.error.code,
        message: name.error.message,
        fix:
          `bell init names the package after its folder. Rename the folder ${folderPath} to a valid crate name (lower-case letters and digits in segments joined by single underscores, such as my_thing) and run bell init again, or write ${MANIFEST_FILE_NAME} by hand.`,
      },
    };
  }

  const sourceRootPath = await loadSourceRootPath(folderPath, name.value);

  if (!sourceRootPath.success)
  {
    return sourceRootPath;
  }

  const scaffold: ProjectScaffold = sourceRootPath.value === null
    ? buildProjectScaffold({ name: name.value, kind: 'library' })
    : { rootFilePath: sourceRootPath.value, files: [] };

  return {
    success: true,
    value: {
      fields: buildNewProjectFields(name.value, scaffold.rootFilePath),
      scaffoldFiles: scaffold.files,
      report: null,
    },
  };
};

// A package of another tool brings its own files, so bell writes none of a new library beside them.
const draftImportedProject = async (
  context: CommandContext,
  from: string | null,
): Promise<BellResult<ProjectDraft>> =>
{
  const imported = await importManifest({ context: context, from: from });

  return imported.success ? { success: true, value: { ...imported.value, scaffoldFiles: [] } } : imported;
};

// null also where a manifest around the folder cannot be loaded, since the notice helps and stops nothing.
const loadLeftPackageNotice = async (folderPath: string, packageName: PackageName): Promise<string | null> =>
{
  const outerProject = await loadProject(folderPath);

  return outerProject.success
    ? formatLeftPackageNotice({
      outerPackageName: outerProject.value.manifest.name,
      folderPath: toProjectRelativePath(outerProject.value.folderPath, folderPath),
      packageName: packageName,
    })
    : null;
};

export const initCommand: Command<'init', InitResult> = {
  run: async (input, context) =>
  {
    const argumentsError = findArgumentsError(input.options.from, input.positionals);

    if (argumentsError !== null)
    {
      return { success: false, error: argumentsError };
    }

    const existsError = await findManifestExistsError(context.cwd);

    if (existsError !== null)
    {
      return { success: false, error: existsError };
    }

    const draft = input.options.from
      ? await draftImportedProject(context, input.positionals[0] ?? null)
      : await draftFolderProject(context.cwd);

    if (!draft.success)
    {
      return draft;
    }

    const nameError = findNewCrateNameError(draft.value.fields.name);

    if (nameError !== null)
    {
      return { success: false, error: nameError };
    }

    const linkedPath = await findLinkedSourcePath(context.cwd, draft.value.fields.root);

    if (!linkedPath.success)
    {
      return linkedPath;
    }

    if (linkedPath.value !== null)
    {
      return { success: false, error: buildSourcesLinkedError(join(context.cwd, linkedPath.value)) };
    }

    // Before the folder has a manifest of its own, which would be the nearest one.
    const leftPackageNotice = await loadLeftPackageNotice(context.cwd, draft.value.fields.name);
    const project = await createProject({
      context: context,
      folderPath: context.cwd,
      fields: draft.value.fields,
      scaffoldFiles: draft.value.scaffoldFiles,
    });

    if (!project.success)
    {
      return project;
    }

    if (leftPackageNotice !== null)
    {
      context.report({ kind: 'notice', text: leftPackageNotice });
    }

    return { success: true, value: { ...project.value, imported: draft.value.report } };
  },
  blocks: (result) =>
  {
    return listCreatedProjectBlocks(result, {
      lines: [],
      blocks: result.imported === null ? [] : listImportBlocks(result.imported),
    });
  },
};
