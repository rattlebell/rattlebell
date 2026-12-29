import { chmod, readlink, rm, writeFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

import type { CommandContext } from '../command.ts';
import type { CommandState } from '../resolve/kept-programs.ts';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';
import type { LsGlobalResult } from './ls-global.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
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
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');

const listPrograms = async (context: CommandContext): Promise<LsGlobalResult> =>
{
  const result = getSpecValue(
    await lsGlobalCommand.run({
      options: { global: true, export: false },
      positionals: [],
    }, context),
  );

  if ('formatVersion' in result)
  {
    throw new Error('Expected a listing');
  }

  return result;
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

  getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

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

  it('names the default registry only in the call that repairs, since the environment may name another one', async () =>
  {
    const { context } = await setUpKeptHttp();
    const drawFromDefaultRegistry = async (): Promise<string> =>
    {
      const result = await listPrograms(context);
      const packages = result.packages.map((listed) =>
      {
        return listed.kind === 'kept' ? { ...listed, registryUrl: DEFAULT_REGISTRY_URL } : listed;
      });

      return drawSpecResult(lsGlobalCommand, { ...result, packages: packages }).plain;
    };

    expect(await drawFromDefaultRegistry()).not.toContain(DEFAULT_REGISTRY_URL);

    await rm(getSpecCommandPath(context, 'http'));

    const plain = await drawFromDefaultRegistry();

    expect(plain).not.toContain('From');
    expect(plain).toContain(`\`bell update -g --registry ${DEFAULT_REGISTRY_URL} @acme/http\` brings`);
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
      title: 'that an update left at the old version',
      state: 'outdated',
      change: async ({ context, republish }) =>
      {
        republish({
          files: [newHttpFile],
          programs: [httpFile.program],
          otherVersions: [{ version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) }],
        });
        getSpecValue(await updateSpecPrograms({ context: stopAfterSpecRecord(context) }));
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
      `\n  \`bell update -g --registry ${published.registry.url} @acme/http\` brings the commands back in order`,
    );
    expect(plain).not.toContain('Remove');
  });

  it.each<{
    title: string;
    replace: (commandPath: string) => Promise<void>;
    removeNamed: (commandPath: string) => Promise<void>;
  }>([
    {
      title: 'something else in its place',
      replace: async (commandPath) =>
      {
        await rm(commandPath);
        await writeFile(commandPath, 'of the person');
      },
      removeNamed: (commandPath) => rm(commandPath),
    },
    {
      title: 'a changed file in the program store',
      replace: async (commandPath) =>
      {
        const programPath = await readlink(commandPath);

        await chmod(programPath, 0o755);
        await writeFile(programPath, 'changed');
      },
      removeNamed: async (commandPath) => rm(await readlink(commandPath)),
    },
  ])('shows a command with $title as replaced, and says what has to go before the update', async (testCase) =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    await testCase.replace(getSpecCommandPath(context, 'http'));
    // The text has to hold beside a command that the update alone brings back.
    await rm(getSpecCommandPath(context, 'migrate'));

    const result = await listPrograms(context);
    const { plain } = drawSpecResult(lsGlobalCommand, result);
    const [, namedPath = ''] = /Remove what stands at (.+), or, where/u.exec(plain) ?? [];

    expect(listStates(result)).toEqual(['replaced', 'missing']);
    expect(namedPath).toBe(getSpecCommandPath(context, 'http'));
    expect(plain).toContain(
      `Then \`bell update -g --registry ${registry.url} @acme/http\` brings the commands back in order`,
    );

    await testCase.removeNamed(namedPath);
    getSpecValue(await updateSpecPrograms({ context: context }));

    expect(listStates(await listPrograms(context))).toEqual(['linked', 'linked']);
  });

  it('shows a command as missing whose first add stopped before its link', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecError(await addSpecPrograms({ context: stopAfterSpecRecord(context), argument: '@acme/http' }));

    expect(listStates(await listPrograms(context))).toEqual(['missing']);
  });

  it('lists a broken record beside the others', async () =>
  {
    const published = await setUpKeptHttp();

    await breakSpecRecord(published, 'acme__other');

    const result = await listPrograms(published.context);

    expect(result.packages).toMatchObject([
      { kind: 'kept', name: 'acme__http' },
      { kind: 'broken', name: 'acme__other', error: { code: 'file-system-failed' } },
    ]);
    expect(drawSpecResult(lsGlobalCommand, result).plain).toContain('Could not read what is kept of @acme/other');
  });

  it('names a program a Mac built "tested, not proved"', async () =>
  {
    const { context } = await setUpSpecMacPackage({ file: httpFile, builtText: '#!/bin/sh\necho built\n' });

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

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
