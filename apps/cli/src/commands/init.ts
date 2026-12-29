import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { basename, join } from 'node:path';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { parsePackageName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { ProjectScaffold } from '../scaffold/project-scaffold.ts';
import type { CreatedProject } from './create-project.ts';

import { findLinkedSourcePath } from '../lib/package-files.ts';
import { loadSourceRootPath } from '../lib/package-sources.ts';
import { loadProject, toProjectRelativePath } from '../lib/project.ts';
import { formatLeftPackageNotice } from '../resolve/left-package.ts';
import { buildProjectScaffold } from '../scaffold/project-scaffold.ts';
import { createProject, findManifestExistsError, listCreatedProjectBlocks } from './create-project.ts';

const buildSourcesLinkedError = (linkPath: string): BellError =>
{
  return {
    code: 'project-folder-linked',
    message: `A link stands at ${linkPath}, and bell reads and writes the sources of a project through no link.`,
    fix:
      `Put the folder or the file itself in the place of the link ${linkPath}, or delete the link, then run \`bell init\` again.`,
  };
};

// null also where the manifest around the folder does not say the name of its package.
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

export const initCommand: Command<'init', CreatedProject> = {
  run: async (input, context) =>
  {
    void input;

    const existsError = await findManifestExistsError(context.cwd);

    if (existsError !== null)
    {
      return { success: false, error: existsError };
    }

    const name = parsePackageName(basename(context.cwd));

    if (!name.success)
    {
      return {
        success: false,
        error: {
          code: name.error.code,
          message: name.error.message,
          fix:
            `bell init names the package after its folder. Rename the folder ${context.cwd} to a valid crate name (lower-case letters and digits in segments joined by single underscores, such as my_thing) and run bell init again, or write ${MANIFEST_FILE_NAME} by hand.`,
        },
      };
    }

    const sourceRootPath = await loadSourceRootPath(context.cwd, name.value);

    if (!sourceRootPath.success)
    {
      return sourceRootPath;
    }

    const scaffold: ProjectScaffold = sourceRootPath.value === null
      ? buildProjectScaffold({ name: name.value, kind: 'library' })
      : { rootFilePath: sourceRootPath.value, files: [] };
    const linkedPath = await findLinkedSourcePath(context.cwd, scaffold.rootFilePath);

    if (!linkedPath.success)
    {
      return linkedPath;
    }

    if (linkedPath.value !== null)
    {
      return { success: false, error: buildSourcesLinkedError(join(context.cwd, linkedPath.value)) };
    }

    // Before the folder has a manifest of its own, which would be the nearest one.
    const leftPackageNotice = await loadLeftPackageNotice(context.cwd, name.value);
    const created = await createProject({
      context: context,
      folderPath: context.cwd,
      name: name.value,
      scaffold: scaffold,
    });

    if (created.success && leftPackageNotice !== null)
    {
      context.report({ kind: 'notice', text: leftPackageNotice });
    }

    return created;
  },
  blocks: (result) => listCreatedProjectBlocks(result, []),
};
