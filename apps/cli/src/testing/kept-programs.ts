import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import type { FakeRegistry } from '@rattlebell/contract/client.fixtures';
import type { BellResult } from '@rattlebell/contract/errors';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { buildBytesAnswer, buildJsonAnswer, createFakeRegistry } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { AddGlobalResult } from '../commands/add-global.ts';
import type { UpdateGlobalResult } from '../commands/update-global.ts';
import type { KeptCommand, KeptPackage, KeptPrograms } from '../lib/kept-programs.ts';
import type { SpecProgramFile, SpecPublishedPackage } from './published-programs.ts';

import { addGlobalCommand } from '../commands/add-global.ts';
import { updateGlobalCommand } from '../commands/update-global.ts';
import { KEPT_PROGRAMS_FOLDER_NAME } from '../lib/kept-programs.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import {
  buildSpecProgramFile,
  createSpecProgramHome,
  SPEC_DOCUMENT_PATH,
  SPEC_PACKAGE_VERSION,
} from './published-programs.ts';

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

// A real home and an in-memory registry for specs of local commands and links.
export const setUpSpecProgramFiles = async (files: SpecProgramFile[]): Promise<{
  context: CommandContext;
  programsFolderPath: string;
  registry: FakeRegistry;
}> =>
{
  const home = await createSpecProgramHome();
  const registry = createFakeRegistry();
  const document = buildSpecPackageDocumentFromVersions({
    name: SPEC_PACKAGE_VERSION.name,
    versions: [buildSpecPackageVersion({ ...SPEC_PACKAGE_VERSION, platform: buildSpecProgramPlatform(files) })],
  });

  registry.answerRoute(`GET ${SPEC_DOCUMENT_PATH}`, [buildJsonAnswer(200, document)]);

  for (const file of files)
  {
    registry.answerRoute(`GET ${file.program.path}`, [buildBytesAnswer(200, file.bytes)]);
  }

  return {
    context: buildSpecCommandContextFromFetch({
      ...home.options,
      env: {},
      fetch: registry.fetch,
      report: () => undefined,
    }),
    programsFolderPath: home.programsFolderPath,
    registry: registry,
  };
};

export const addSpecPrograms = async (params: {
  context: CommandContext;
  // As a person types the package.
  argument: string;
  bin?: string;
  allowYoung?: boolean;
  // Confirmed when left out.
  yes?: boolean;
}): Promise<BellResult<AddGlobalResult>> =>
{
  const result = await addGlobalCommand.run({
    options: {
      'global': true,
      'compiler': null,
      'allow-young': params.allowYoung ?? false,
      'from': null,
      'bin': params.bin ?? null,
      'yes': params.yes ?? true,
    },
    positionals: [params.argument],
  }, params.context);

  if (!result.success)
  {
    return result;
  }

  if ('packages' in result.value)
  {
    throw new Error('Expected the result of adding one package');
  }

  return { success: true, value: result.value };
};

export const updateSpecPrograms = (params: {
  context: CommandContext;
  // Every kept package when left out.
  names?: string[];
  // Confirmed when left out.
  yes?: boolean;
  dryRun?: boolean;
}): Promise<BellResult<UpdateGlobalResult>> =>
{
  return updateGlobalCommand.run({
    options: { 'global': true, 'compiler': null, 'dry-run': params.dryRun ?? false, 'yes': params.yes ?? true },
    positionals: params.names ?? [],
  }, params.context);
};

export const buildSpecKeptCommand = (name: string): KeptCommand =>
{
  return {
    name: programNameSchema.parse(name),
    path: `/home/user/.local/bin/${name}`,
    origin: 'proved',
    integrity: computeIntegrity(Buffer.from(name)),
  };
};

// @acme/http 1.2.0, kept with its one program http, but for the fields a spec states.
export const buildSpecKeptPackage = (fields: Partial<KeptPackage>): KeptPackage =>
{
  return {
    registryUrl: 'https://registry.example',
    name: packageNameSchema.parse('acme__http'),
    version: versionSchema.parse('1.2.0'),
    dependencies: {},
    requestedPrograms: { kind: 'every' },
    commands: [buildSpecKeptCommand('http')],
    ...fields,
  };
};

type SpecRecordHome = Pick<SpecPublishedPackage, 'programsFolderPath'>;

// The name as the registry writes it, such as acme__http.
export const getSpecRecordPath = (published: SpecRecordHome, name: string): string =>
{
  return join(dirname(published.programsFolderPath), KEPT_PROGRAMS_FOLDER_NAME, `${name}.json`);
};

// Leaves a record nobody can read, and answers its path.
export const breakSpecRecord = async (published: SpecRecordHome, name: string): Promise<string> =>
{
  const recordPath = getSpecRecordPath(published, name);

  await mkdir(dirname(recordPath), { recursive: true });
  await writeFile(recordPath, '{');

  return recordPath;
};

// What a shell prints that has the command folder in its PATH; it fails for a command it does not find.
export const runSpecShell = async (context: CommandContext, commandText: string): Promise<string> =>
{
  skipWithoutPosixShell();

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
