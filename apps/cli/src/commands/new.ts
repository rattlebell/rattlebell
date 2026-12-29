import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { findNewCrateNameError } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { CreatedProject } from './create-project.ts';

import { attemptFileSystemCallTolerating } from '../lib/file-system.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { parseProse } from '../output/blocks.ts';
import { buildProjectScaffold } from '../scaffold/project-scaffold.ts';
import { buildNewProjectFields, createProject, listCreatedProjectBlocks } from './create-project.ts';

const buildFolderExistsError = (folderPath: string): BellError =>
{
  return {
    code: 'folder-exists',
    message: `${folderPath} already exists, and bell new makes a folder of its own.`,
    fix:
      `Run \`bell new\` with another name, or, where ${folderPath} is the folder to make a project, run \`bell init\` in it.`,
  };
};

// In one step, so a folder that stands, also one another process makes at the same moment, is never taken for the new one.
const claimProjectFolder = async (folderPath: string): Promise<BellResult<null>> =>
{
  const created = await attemptFileSystemCallTolerating({
    action: 'create the folder',
    path: folderPath,
    toleratedSystemCodes: ['EEXIST'],
    call: async (): Promise<'created'> =>
    {
      await mkdir(folderPath);

      return 'created';
    },
  });

  if (!created.success)
  {
    return created;
  }

  return created.value === null
    ? { success: false, error: buildFolderExistsError(folderPath) }
    : { success: true, value: null };
};

export const newCommand: Command<'new', CreatedProject> = {
  run: async (input, context) =>
  {
    const name = parsePackageNameArgument(input.positionals, commandCatalogue.new.usage);

    if (!name.success)
    {
      return name;
    }

    const nameError = findNewCrateNameError(name.value);

    if (nameError !== null)
    {
      return { success: false, error: nameError };
    }

    const folderPath = join(context.cwd, name.value);
    const claimed = await claimProjectFolder(folderPath);

    if (!claimed.success)
    {
      return claimed;
    }

    const scaffold = buildProjectScaffold({ name: name.value, kind: input.options.bin ? 'program' : 'library' });
    const project = await createProject({
      context: context,
      folderPath: folderPath,
      fields: buildNewProjectFields(name.value, scaffold.rootFilePath),
      scaffoldFiles: scaffold.files,
    });

    if (project.success)
    {
      return project;
    }

    // Another process may have written into the folder meanwhile, so bell deletes nothing of it.
    return {
      success: false,
      error: {
        ...project.error,
        fix:
          `${project.error.fix} \`bell new\` made the folder ${folderPath}, which stays: look at what it holds and delete it before you run \`bell new\` again.`,
      },
    };
  },
  blocks: (result) =>
  {
    return listCreatedProjectBlocks(result, {
      lines: [parseProse(`Go to its folder first: \`cd ${basename(result.folderPath)}\``)],
      blocks: [],
    });
  },
};
