import type { SpecPublishedPackage } from '../testing/published-programs.ts';

import { chmod, lstat, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecPerson, listSpecNoticeTexts, SPEC_SUPPORTED_HOST } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecKeptCommand,
  buildSpecKeptPackage,
  buildSpecProgramPlatform,
  buildSpecVersionFile,
  getSpecCommandPath,
  getSpecRecordPath,
  runSpecShell,
  stopAfterSpecRecord,
} from '../testing/kept-programs.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { buildSpecWithheldProgram } from '../testing/package-documents.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import { listSpecFileRequests, setUpSpecPublishedPackage } from '../testing/published-programs.ts';
import { addGlobalCommand } from './add-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');

const newVersion = { version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) };

const yank = { yankedAt: '2025-12-31T00:00:00.000Z', message: 'It leaks.' };

const withheldMigrate = buildSpecWithheldProgram({
  name: 'migrate',
  cause: { kind: 'license-not-open', name: 'acme__http', version: '1.2.0', license: 'BUSL-1.1' },
});

const listRecordNames = async (published: SpecPublishedPackage): Promise<string[]> =>
{
  return getSpecValue(await published.context.keptPrograms.loadKeptPackages()).map((record) => record.name);
};

// A record of another package, whose commands no link stands for.
const saveOtherPackage = async (published: SpecPublishedPackage, commandName: string): Promise<void> =>
{
  const otherPackage = buildSpecKeptPackage({
    name: packageNameSchema.parse('acme__other'),
    commands: [buildSpecKeptCommand(commandName)],
  });

  getSpecValue(
    await published.context.keptPrograms.runExclusively((changes) => changes.saveKeptPackage(otherPackage)),
  );
};

describe('the commands bell add -g makes', () =>
{
  it('makes every program a command that a shell runs, and answers all of them by name', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [migrateFile, httpFile] });
    const { context } = published;

    const result = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(result).toEqual({
      name: 'acme__http',
      version: '1.2.0',
      outcome: 'added',
      commands: [
        { name: 'http', path: getSpecCommandPath(context, 'http'), origin: 'proved', integrity: httpFile.integrity },
        {
          name: 'migrate',
          path: getSpecCommandPath(context, 'migrate'),
          origin: 'proved',
          integrity: migrateFile.integrity,
        },
      ],
      removedCommands: [],
      commandFolder: context.commandFolderPath,
      isCommandFolderOnPath: false,
    });
    expect(await runSpecShell(context, 'http; migrate')).toBe('http 1.2.0\nmigrate 1.2.0');
    expect(await readlink(getSpecCommandPath(context, 'http'))).toBe(
      join(published.programsFolderPath, integrityToHexDigest(httpFile.integrity), 'http'),
    );
  });

  it('changes and asks nothing at a second call', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };
    const recordPath = getSpecRecordPath(published, 'acme__http');

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', yes: false }));

    const recordInode = (await lstat(recordPath)).ino;
    const second = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', yes: false }));

    expect(second.outcome).toBe('unchanged');
    expect(person.questions).toHaveLength(1);
    expect(listSpecFileRequests(published.registry)).toHaveLength(1);
    expect((await lstat(recordPath)).ino).toBe(recordInode);
  });

  it('is the same command as bell install -g', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    const run = await runSpecBellInContext(published.context, ['--json', 'install', '-g', '--yes', '@acme/http']);

    expect(run.exitStatus).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, result: { outcome: 'added' } });
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });

  it('says how to name a package, and which command installs the project', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const input = { options: { 'global': true, 'allow-young': false, 'bin': null, 'yes': true }, positionals: [] };
    const error = getSpecError(await addGlobalCommand.run(input, published.context));

    expect(error.code).toBe('invalid-request');
    expect(error.fix).toContain('written as @acme/http');
    expect(error.fix).toContain('`bell install` without -g installs the project.');
  });

  it('keeps the program --bin names, adds the next one to it, and all of them without --bin', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      files: [httpFile, migrateFile, buildSpecVersionFile('serve', '1.2.0')],
    });
    const listNames = async (bin?: string): Promise<string[]> =>
    {
      const options = bin === undefined ? {} : { bin: bin };
      const result = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', ...options }));

      return result.commands.map((command) => command.name);
    };

    expect(await listNames('migrate')).toEqual(['migrate']);
    expect(await readdir(context.commandFolderPath)).toEqual(['migrate']);
    expect(await listNames('http')).toEqual(['http', 'migrate']);
    expect(await listNames()).toEqual(['http', 'migrate', 'serve']);
    // Kept with every program, it stays so.
    expect(await listNames('http')).toEqual(['http', 'migrate', 'serve']);
    expect(listSpecFileRequests(registry)).toHaveLength(3);
  });

  it('refuses a program the version does not have', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: [httpFile] });

    expect(getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http@1.2.0', bin: 'serve' })))
      .toMatchObject({
        code: 'program-not-found',
        fix: `Name one of them, such as \`bell add -g --bin http --registry ${registry.url} @acme/http@1.2.0\`.`,
      });
  });

  it('stops for one withheld program among several, and keeps the others with --bin', async () =>
  {
    const published = await setUpSpecPublishedPackage({
      files: [httpFile],
      programs: [httpFile.program, withheldMigrate],
    });

    const error = getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    expect(error.code).toBe('program-not-found');
    expect(error.message).toContain('The registry does not pass on the program migrate');
    expect(error.fix).toContain(
      `Or keep http with --bin, as in \`bell add -g --bin http --registry ${published.registry.url} @acme/http\`.`,
    );
    expect(await isPathPresent(published.context.commandFolderPath)).toBe(false);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'http' }));

    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });

  it('names no other program where this machine gets none', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({
      files: [httpFile, migrateFile],
      host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' },
    });
    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(error.code).toBe('host-unsupported');
    expect(error.fix).not.toContain('--bin');
  });
});

describe('the question of bell add -g', () =>
{
  it('downloads and makes nothing while nobody agreed, and names the call that passes', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const context = { ...published.context, registryUrl: DEFAULT_REGISTRY_URL };

    const error = getSpecError(
      await addSpecPrograms({ context: context, argument: '@acme/http@1.2.0', bin: 'http', yes: false }),
    );

    expect(error.code).toBe('confirmation-required');
    expect(error.fix).toContain('as in `bell add -g --yes --bin http @acme/http@1.2.0`.');
    expect(listSpecFileRequests(published.registry)).toEqual([]);
    expect(await listRecordNames(published)).toEqual([]);
    expect(await isPathPresent(context.commandFolderPath)).toBe(false);
  });
});

describe('a command name that is taken', () =>
{
  it.each([
    {
      title: 'a file in the command folder',
      take: async ({ context }: SpecPublishedPackage) =>
      {
        await mkdir(context.commandFolderPath);
        await writeFile(getSpecCommandPath(context, 'http'), 'of the person');
      },
      holder: ({ context }: SpecPublishedPackage) =>
      {
        return `something else stands at ${getSpecCommandPath(context, 'http')}`;
      },
      fix: 'Remove or rename the other command, then run the same command again.',
    },
    {
      title: 'a command the PATH finds elsewhere',
      take: async ({ context }: SpecPublishedPackage) =>
      {
        await writeFile(join(context.cwd, 'http'), '#!/bin/sh\n', { mode: 0o755 });
      },
      holder: ({ context }: SpecPublishedPackage) => `the PATH finds ${join(context.cwd, 'http')}`,
      fix: 'Remove or rename the other command, then run the same command again.',
    },
    {
      title: 'the record of another package',
      take: (published: SpecPublishedPackage) => saveOtherPackage(published, 'http'),
      holder: () => 'a command of the kept package @acme/other',
      fix: '`bell remove -g @acme/other` takes the commands of @acme/other away.',
    },
  ])('is refused for $title before the question, and what holds it stays', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });
    const person = buildSpecPerson('y');
    const context = {
      ...published.context,
      // The current folder stands for any other folder of the PATH.
      env: { PATH: `${published.context.commandFolderPath}:${published.context.cwd}` },
      askPerson: person.askPerson,
    };

    await testCase.take(published);

    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http', yes: false }));

    expect(error).toEqual({
      code: 'command-taken',
      message: `@acme/http 1.2.0 needs command names that are taken: http (${
        testCase.holder(published)
      }). bell replaces no command of others.`,
      fix:
        `${testCase.fix} Or keep migrate with --bin, as in \`bell add -g --bin migrate --registry ${published.registry.url} @acme/http\`.`,
    });
    expect(person.questions).toEqual([]);
    expect(listSpecFileRequests(published.registry)).toEqual([]);
    expect(await listRecordNames(published)).not.toContain('acme__http');
  });

  it('leaves the file of the other byte for byte', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });
    const commandPath = getSpecCommandPath(context, 'http');

    await mkdir(context.commandFolderPath);
    await writeFile(commandPath, 'of the person');

    const inode = (await lstat(commandPath)).ino;

    getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(await readFile(commandPath, 'utf8')).toBe('of the person');
    expect((await lstat(commandPath)).ino).toBe(inode);
  });

  it('is refused for a name of bell, and names the call that runs the program without a command', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [buildSpecVersionFile('bell', '1.2.0')] });

    expect(getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }))).toEqual({
      code: 'command-taken',
      message:
        '@acme/http 1.2.0 needs command names that are taken: bell (a name of bell itself). bell replaces no command of others.',
      fix:
        `\`bell x --bin bell --registry ${published.registry.url} @acme/http\` runs bell without a command of its own.`,
    });
  });

  it('names every taken name in one error', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });

    await saveOtherPackage(published, 'migrate');
    await mkdir(published.context.commandFolderPath);
    await symlink('/usr/bin/env', getSpecCommandPath(published.context, 'http'));

    const error = getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    expect(error.message).toContain('http (something else stands at');
    expect(error.message).toContain('migrate (a command of the kept package @acme/other)');
    expect(error.fix).toBe(
      'Remove or rename the other command, then run the same command again. `bell remove -g @acme/other` takes the commands of @acme/other away.',
    );
  });

  it('replaces nothing that came to the place while the question waited, and finishes at the next call', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const commandPath = getSpecCommandPath(published.context, 'http');
    const person = buildSpecPerson('y', async () =>
    {
      await mkdir(published.context.commandFolderPath);
      await writeFile(commandPath, 'of the person');
    });

    const context = { ...published.context, askPerson: person.askPerson };
    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http', yes: false }));

    expect(error.code).toBe('command-taken');
    expect(await readFile(commandPath, 'utf8')).toBe('of the person');

    await rm(commandPath);

    expect(getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).outcome).toBe(
      'updated',
    );
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });
});

describe('a package that is kept already', () =>
{
  it('stays at its version while a newer one is out, and names the command that moves it', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'http' }));
    published.republish({
      files: [httpFile, migrateFile, newHttpFile],
      programs: [httpFile.program, migrateFile.program],
      otherVersions: [newVersion],
    });

    const result = getSpecValue(
      await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'migrate' }),
    );

    expect(result).toMatchObject({ outcome: 'updated', version: '1.2.0' });
    expect(await runSpecShell(published.context, 'http; migrate')).toBe('http 1.2.0\nmigrate 1.2.0');
    expect(listSpecNoticeTexts(published.reportedEvents)).toEqual([
      `@acme/http stays at the kept version 1.2.0; \`bell update -g --registry ${published.registry.url} @acme/http\` moves it to 1.3.0`,
    ]);
  });

  it('asks a person for a program that is new at the version a script kept with --yes', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'http' }));

    const error = getSpecError(
      await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'migrate', yes: false }),
    );

    expect(error.code).toBe('confirmation-required');
    expect(await readdir(published.context.commandFolderPath)).toEqual(['http']);

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'migrate', yes: false }));

    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toContain('migrate (proved)');
    expect(person.questions[0]).not.toContain('http (proved)');
  });

  it('adds a program without a question to a version a person said yes to', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'http', yes: false }));
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'migrate', yes: false }));

    expect(person.questions).toHaveLength(1);
  });

  it.each([
    { title: 'the registry does not list', content: { files: [httpFile] }, version: '9.9.9', start: '' },
    {
      title: 'that is yanked',
      content: { files: [httpFile], otherVersions: [{ ...newVersion, yank: yank }] },
      version: '1.3.0',
      start: '',
    },
    {
      title: 'that is too young',
      content: {
        files: [httpFile],
        otherVersions: [{ ...newVersion, publishedAt: '2026-01-01T00:00:00.000Z' }],
      },
      version: '1.3.0',
      start: 'Run the command again after 2026-01-04T00:00:00.000Z',
    },
  ])('names the update as the way to the newest version after a version $title', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage(testCase.content);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@1.2.0' }));

    const argument = `@acme/http@${testCase.version}`;
    const { fix } = getSpecError(await addSpecPrograms({ context: published.context, argument: argument }));

    expect(fix.startsWith(testCase.start)).toBe(true);
    expect(fix).toContain(
      `Run \`bell update -g --registry ${published.registry.url} @acme/http\` to move the package to the newest version bell takes, or name another version behind an @.`,
    );
    expect(fix).not.toContain('or none to take the newest');
  });

  it('names the calls that go on at the kept version without a program whose name was taken since', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      files: [httpFile, migrateFile, buildSpecVersionFile('serve', '1.2.0')],
      otherVersions: [newVersion],
    });
    const commandPath = getSpecCommandPath(context, 'migrate');

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http@1.2.0', bin: 'http' }));
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'migrate' }));
    await rm(commandPath);
    await writeFile(commandPath, 'of the person');

    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'serve' }));
    const formatKeepCall = (name: string): string =>
    {
      return `\`bell add -g --bin ${name} --registry ${registry.url} @acme/http@1.2.0\``;
    };

    expect(error.code).toBe('command-taken');
    expect(error.fix).toBe(
      `Remove or rename the other command, then run the same command again. Or keep http and serve alone: run \`bell remove -g @acme/http\`, then ${
        formatKeepCall('http')
      }, then ${formatKeepCall('serve')}.`,
    );
  });

  it('moves whole to the version a call names, and loses the command that version dropped', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({ files: [newHttpFile], programs: [httpFile.program], otherVersions: [newVersion] });

    const result = getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@1.3.0' }));

    expect(result).toMatchObject({ outcome: 'updated', version: '1.3.0', removedCommands: ['migrate'] });
    expect(await readdir(published.context.commandFolderPath)).toEqual(['http']);
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.3.0');
  });

  it('keeps its commands after a yank of the version, and names the way on', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({
      files: [httpFile],
      versionFields: { yank: yank },
    });

    const error = getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    expect(error.code).toBe('version-yanked');
    expect(error.fix).toContain(`Run \`bell update -g --registry ${published.registry.url} @acme/http\``);
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });

  it('gets back a link that went, and a file the store lost', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    await rm(getSpecCommandPath(published.context, 'http'));

    expect(getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).outcome).toBe(
      'updated',
    );
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');

    await rm(published.programsFolderPath, { recursive: true });
    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', yes: false }));

    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
    expect(listSpecFileRequests(published.registry)).toHaveLength(2);
  });

  it('ends for a stored file that changed, and names it', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    const programPath = await readlink(getSpecCommandPath(published.context, 'http'));

    await chmod(programPath, 0o755);
    await writeFile(programPath, 'changed');

    const error = getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    expect(error.code).toBe('integrity-mismatch');
    expect(error.fix).toContain(`Delete ${programPath}`);
  });

  it('finishes what a stop between the record and the links left open', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecError(await addSpecPrograms({ context: stopAfterSpecRecord(published.context), argument: '@acme/http' }));

    expect(await listRecordNames(published)).toEqual(['acme__http']);
    expect(await isPathPresent(getSpecCommandPath(published.context, 'http'))).toBe(false);
    expect(getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).outcome).toBe(
      'updated',
    );
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });

  it('leaves its commands in their folder when RATTLEBELL_BIN_DIR names another one', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile] });
    const otherContext = { ...published.context, commandFolderPath: join(published.context.cwd, 'other') };

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'http' }));

    const result = getSpecValue(
      await addSpecPrograms({ context: otherContext, argument: '@acme/http', bin: 'migrate' }),
    );

    expect(result.commands.map((command) => command.path)).toEqual([
      getSpecCommandPath(published.context, 'http'),
      getSpecCommandPath(otherContext, 'migrate'),
    ]);
    expect(await readdir(published.context.commandFolderPath)).toEqual(['http']);
    expect(await readdir(otherContext.commandFolderPath)).toEqual(['migrate']);
  });

  it('is refused from another registry, and stays as it is', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    const requestCount = published.registry.requests.length;
    const context = { ...published.context, registryUrl: DEFAULT_REGISTRY_URL };
    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(error).toEqual({
      code: 'registry-mismatch',
      message:
        `The commands of @acme/http are kept from the registry ${published.registry.url}, and this call takes packages from ${DEFAULT_REGISTRY_URL}.`,
      fix:
        `To take it from ${DEFAULT_REGISTRY_URL}, run \`bell remove -g @acme/http\` first, then the same command again. To update it where it is, run \`bell update -g --registry ${published.registry.url} @acme/http\`.`,
    });
    expect(published.registry.requests).toHaveLength(requestCount);
  });
});

describe('the records behind bell add -g', () =>
{
  it.each(['acme__http', 'acme__other'])('ends for the broken record of %s before any request', async (name) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const recordPath = await breakSpecRecord(published, name);
    const error = getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toContain(recordPath);
    expect(published.registry.requests).toEqual([]);
  });

  it('names the own broken record before another one that sorts first', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    await breakSpecRecord(published, 'acme__aaa');

    const recordPath = await breakSpecRecord(published, 'acme__http');

    expect(getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).message)
      .toContain(recordPath);
  });

  it('lets one of two calls at once end, and takes the second one afterwards', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const person = buildSpecPerson('y', async () =>
    {
      expect(getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).code).toBe(
        'kept-programs-busy',
      );
    });

    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', yes: false }));

    expect(person.questions).toHaveLength(1);
    expect(getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).outcome).toBe(
      'unchanged',
    );
  });
});

describe('what bell add -g says', () =>
{
  it('shows the commands, and the line for a PATH without their folder', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: [httpFile] });
    const result = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(drawSpecResult(addGlobalCommand, result).plain.replaceAll(context.commandFolderPath, '/home/user/bin'))
      .toBe(`Added the commands of @acme/http 1.2.0
  http  proved  /home/user/bin/http
warning  /home/user/bin is not in your PATH. Add this line to the startup file of your shell
  export PATH='/home/user/bin':"$PATH"
`);
  });

  it('says nothing of a PATH that holds the folder', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const context = { ...published.context, env: { PATH: `/usr/bin:${published.context.commandFolderPath}` } };
    const result = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(result.isCommandFolderOnPath).toBe(true);
    expect(drawSpecResult(addGlobalCommand, result).plain).not.toContain('PATH');
  });

  it('names a program a Mac built "tested, not proved" at each call, and builds it once', async () =>
  {
    const { context, proofSystem } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho built\n',
    });
    const first = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    const second = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(first.commands).toMatchObject([{ name: 'http', origin: 'built' }]);
    expect(second.outcome).toBe('unchanged');
    expect(drawSpecResult(addGlobalCommand, first).plain).toContain('http  tested, not proved  ');
    expect(drawSpecResult(addGlobalCommand, second).plain).toContain('http  tested, not proved  ');
    expect(await runSpecShell(context, 'http')).toBe('built');
    expect(proofSystem.buildRuns).toHaveLength(1);
  });
});
