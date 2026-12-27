import { chmod, readlink, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

import type { CommandContext } from '../command.ts';
import type { CommandState } from '../resolve/kept-programs.ts';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';
import type { LsGlobalResult } from './ls-global.ts';

import { KEPT_PROGRAMS_FOLDER_NAME } from '../lib/kept-programs.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  buildSpecProgramPlatform,
  buildSpecVersionFile,
  getSpecCommandPath,
  stopAfterSpecRecord,
  updateSpecPrograms,
} from '../testing/kept-programs.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { setUpSpecPublishedPackage } from '../testing/published-programs.ts';
import { lsGlobalCommand } from './ls-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');

const listPrograms = async (context: CommandContext): Promise<LsGlobalResult> =>
{
  return getSpecValue(await lsGlobalCommand.run({ options: { global: true }, positionals: [] }, context));
};

const listStates = (result: LsGlobalResult): CommandState[] =>
{
  return result.packages.flatMap((listed) =>
  {
    return listed.kind === 'kept' ? listed.commands.map((command) => command.state) : [];
  });
};

const setUpKeptHttp = async (): Promise<SpecPublishedPackage> =>
{
  const published = await setUpSpecPublishedPackage({ files: [httpFile] });

  getSpecValue(await addSpecPrograms(published.context, '@acme/http'));

  return published;
};

describe('bell ls -g', () =>
{
  it('lists each package with its commands, and asks no registry', async () =>
  {
    const { context, registry } = await setUpKeptHttp();
    const requestCount = registry.requests.length;
    const result = await listPrograms(context);

    expect(result).toEqual({
      commandFolder: context.commandFolderPath,
      packages: [{
        kind: 'kept',
        name: 'acme__http',
        version: '1.2.0',
        registryUrl: registry.url,
        commands: [{
          name: 'http',
          path: getSpecCommandPath(context, 'http'),
          origin: 'proved',
          integrity: httpFile.integrity,
          state: 'linked',
        }],
      }],
    });
    expect(registry.requests).toHaveLength(requestCount);
    expect(drawSpecResult(lsGlobalCommand, result).plain).toBe(
      `@acme/http 1.2.0\n  From ${registry.url}\n  http  proved  ${getSpecCommandPath(context, 'http')}  linked\n`,
    );
  });

  it('names the registry only where it is not the default one', async () =>
  {
    const result = await listPrograms((await setUpKeptHttp()).context);
    const packages = result.packages.map((listed) =>
    {
      return listed.kind === 'kept' ? { ...listed, registryUrl: DEFAULT_REGISTRY_URL } : listed;
    });

    expect(drawSpecResult(lsGlobalCommand, { ...result, packages: packages }).plain).not.toContain('From');
  });

  it.each<{ title: string; state: CommandState; change: (published: SpecPublishedPackage) => Promise<void>; }>([
    {
      title: 'without its link',
      state: 'missing',
      change: ({ context }) => rm(getSpecCommandPath(context, 'http')),
    },
    {
      title: 'whose file the store lost',
      state: 'missing',
      change: ({ programsFolderPath }) => rm(programsFolderPath, { recursive: true }),
    },
    {
      title: 'with a file of others in its place',
      state: 'replaced',
      change: async ({ context }) =>
      {
        await rm(getSpecCommandPath(context, 'http'));
        await writeFile(getSpecCommandPath(context, 'http'), 'of the person');
      },
    },
    {
      title: 'whose file in the store somebody changed',
      state: 'replaced',
      change: async ({ context }) =>
      {
        const programPath = await readlink(getSpecCommandPath(context, 'http'));

        await chmod(programPath, 0o755);
        await writeFile(programPath, 'changed');
      },
    },
    {
      title: 'that an update left at the old version',
      state: 'outdated',
      change: async ({ context, republish }) =>
      {
        republish({
          files: [newHttpFile],
          programs: [httpFile.program],
          otherVersions: [{ version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) }],
        });
        getSpecValue(await updateSpecPrograms(stopAfterSpecRecord(context)));
      },
    },
  ])('shows a command $title as $state, and names the command that repairs it', async (testCase) =>
  {
    const published = await setUpKeptHttp();

    await testCase.change(published);

    const result = await listPrograms(published.context);
    const { plain } = drawSpecResult(lsGlobalCommand, result);

    expect(listStates(result)).toEqual([testCase.state]);
    expect(plain).toContain(testCase.state);
    expect(plain).toContain(
      `\`bell update -g --registry ${published.registry.url} @acme/http\` brings the commands back in order`,
    );
  });

  it('shows a command as missing whose first add stopped before its link', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecError(await addSpecPrograms(stopAfterSpecRecord(context), '@acme/http'));

    expect(listStates(await listPrograms(context))).toEqual(['missing']);
  });

  it('lists a broken record beside the others', async () =>
  {
    const { context, programsFolderPath } = await setUpKeptHttp();
    const recordPath = join(dirname(programsFolderPath), KEPT_PROGRAMS_FOLDER_NAME, 'acme__other.json');

    await writeFile(recordPath, '{');

    const result = await listPrograms(context);

    expect(result.packages).toMatchObject([
      { kind: 'kept', name: 'acme__http' },
      { kind: 'broken', name: 'acme__other', error: { code: 'file-system-failed' } },
    ]);
    expect(drawSpecResult(lsGlobalCommand, result).plain).toContain('Could not read what is kept of @acme/other');
  });

  it('names a program a Mac built "tested, not proved"', async () =>
  {
    const { context } = await setUpSpecMacPackage({ file: httpFile, builtText: '#!/bin/sh\necho built\n' });

    getSpecValue(await addSpecPrograms(context, '@acme/http'));

    expect(drawSpecResult(lsGlobalCommand, await listPrograms(context)).plain).toContain(
      'http  tested, not proved  ',
    );
  });

  it('says that nothing is kept', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });

    expect(drawSpecResult(lsGlobalCommand, await listPrograms(context)).plain).toBe(
      'No programs are kept. `bell add -g <name>` keeps those of a package\n',
    );
  });
});
