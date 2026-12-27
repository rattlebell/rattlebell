import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { AddGlobalResult } from '../commands/add-global.ts';
import type { UpdateGlobalResult } from '../commands/update-global.ts';
import type { KeptPrograms } from '../lib/kept-programs.ts';
import type { SpecProgramFile } from './published-programs.ts';

import { addGlobalCommand } from '../commands/add-global.ts';
import { updateGlobalCommand } from '../commands/update-global.ts';
import { buildSpecProgramCheck } from './package-documents.ts';
import { buildSpecProgramFile } from './published-programs.ts';

// A program that says its name and its version, at a path of its version alone.
export const buildSpecVersionFile = (name: string, version: string): SpecProgramFile =>
{
  const file = buildSpecProgramFile(name, `#!/bin/sh\necho ${name} ${version}\n`);

  return { ...file, program: { ...file.program, path: `/api/programs/${version}/${name}` } };
};

// The platform of a version with these programs and nothing below it.
export const buildSpecProgramPlatform = (
  files: Pick<SpecProgramFile, 'program'>[],
): ReturnType<typeof buildSpecProgramCheck>[] =>
{
  return [buildSpecProgramCheck([{ dependencies: {}, programs: files.map((file) => file.program) }])];
};

type AddOptions = {
  bin?: string;
  // Confirmed when left out.
  yes?: boolean;
};

export const addSpecPrograms = (
  context: CommandContext,
  argument: string,
  options: AddOptions = {},
): Promise<BellResult<AddGlobalResult>> =>
{
  return addGlobalCommand.run({
    options: { global: true, bin: options.bin ?? null, yes: options.yes ?? true },
    positionals: [argument],
  }, context);
};

export const updateSpecPrograms = (
  context: CommandContext,
  names: string[] = [],
  options: Pick<AddOptions, 'yes'> = {},
): Promise<BellResult<UpdateGlobalResult>> =>
{
  return updateGlobalCommand.run({ options: { global: true, yes: options.yes ?? true }, positionals: names }, context);
};

// What a shell prints that has the command folder in its PATH; it fails for a command it does not find.
export const runSpecShell = async (context: CommandContext, commandText: string): Promise<string> =>
{
  const { stdout } = await promisify(execFile)('/bin/sh', ['-c', commandText], {
    env: { PATH: `${context.commandFolderPath}:/usr/bin:/bin` },
  });

  return stdout.trim();
};

export const getSpecCommandPath = (context: CommandContext, name: string): string =>
{
  return join(context.commandFolderPath, name);
};

// The context of a bell that is stopped once it saved a record, before it makes or moves a link.
export const stopAfterSpecRecord = (context: CommandContext): CommandContext =>
{
  const keptPrograms: KeptPrograms = {
    ...context.keptPrograms,
    runExclusively: (run) =>
    {
      return context.keptPrograms.runExclusively((changes) =>
      {
        return run({
          ...changes,
          saveKeptPackage: async (keptPackage) =>
          {
            const saved = await changes.saveKeptPackage(keptPackage);

            return saved.success
              ? { success: false, error: { code: 'internal', message: 'The spec stops here.', fix: 'Go on.' } }
              : saved;
          },
        });
      });
    },
  };

  return { ...context, keptPrograms: keptPrograms };
};
