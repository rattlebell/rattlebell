import { basename } from 'node:path';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { parsePackageName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { CreatedProject } from './create-project.ts';

import { loadSourceRootPath } from '../lib/package-sources.ts';
import { createProject, findManifestExistsError, listCreatedProjectBlocks } from './create-project.ts';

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

    return createProject({
      context: context,
      folderPath: context.cwd,
      name: name.value,
      sources: rootFilePath.value === null
        ? { kind: 'missing', crateKind: 'library' }
        : { kind: 'present', rootFilePath: rootFilePath.value },
    });
  },
  blocks: (result) => listCreatedProjectBlocks(result, []),
};
