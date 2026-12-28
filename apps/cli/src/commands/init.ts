import type { BellError } from '@rattlebell/contract/errors';

import { basename, join } from 'node:path';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { parsePackageName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { CreatedProject } from './create-project.ts';

import { findLinkedSourcePath } from '../lib/package-files.ts';
import { loadSourceRootPath } from '../lib/package-sources.ts';
import { buildProjectScaffold } from '../scaffold/project-scaffold.ts';
import { createProject, findManifestExistsError, listCreatedProjectBlocks } from './create-project.ts';

const buildSourcesLinkedError = (linkPath: string): BellError =>
{
  return {
    code: 'project-folder-linked',
    message: `A link stands at ${linkPath}, and bell writes the sources of a project through no link.`,
    fix:
      `Put the folder itself in the place of the link ${linkPath}, or delete the link, then run \`bell init\` again.`,
  };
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

    const rootFilePath = await loadSourceRootPath(context.cwd);

    if (!rootFilePath.success)
    {
      return rootFilePath;
    }

    if (rootFilePath.value !== null)
    {
      return createProject({
        context: context,
        folderPath: context.cwd,
        name: name.value,
        scaffold: { rootFilePath: rootFilePath.value, files: [] },
      });
    }

    const scaffold = buildProjectScaffold({ name: name.value, kind: 'library' });
    const linkedPath = await findLinkedSourcePath(context.cwd, scaffold.rootFilePath);

    if (!linkedPath.success)
    {
      return linkedPath;
    }

    if (linkedPath.value !== null)
    {
      return { success: false, error: buildSourcesLinkedError(join(context.cwd, linkedPath.value)) };
    }

    return createProject({
      context: context,
      folderPath: context.cwd,
      name: name.value,
      scaffold: scaffold,
    });
  },
  blocks: (result) => listCreatedProjectBlocks(result, []),
};
