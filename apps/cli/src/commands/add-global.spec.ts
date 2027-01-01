import type { BellError } from '@rattlebell/contract/errors';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';

import { chmod, lstat, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

import { skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecWithheldProgram } from '@rattlebell/contract/package-document.fixtures';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { getSpecRunError, getSpecRunResult } from '../testing/bell-run.ts';
import {
  buildSpecPerson,
  listSpecNoticeTexts,
  SPEC_INTEL_MAC_HOST,
  SPEC_MAC_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_WINDOWS_HOST,
} from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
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
  setUpSpecProgramFiles,
  stopAfterSpecRecord,
} from '../testing/kept-programs.ts';
import { createSpecLocalCompiler, SPEC_LOCAL_COMMIT } from '../testing/local-compiler.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  buildSpecContentAboveIo,
  buildSpecWaitingFixContent,
  buildSpecYoungFixContent,
  listSpecFileRequests,
  listSpecOptionWords,
  setUpSpecPublishedPackage,
  SPEC_WAITING_FIX_LINE,
  SPEC_YANK,
  SPEC_YOUNG_FIELDS,
  SPEC_YOUNG_FIX_LINE,
  specWaitingFix,
  specYoungFix,
} from '../testing/published-programs.ts';
import { addGlobalCommand } from './add-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');

const newVersion = { version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) };

const oldLinuxHost = {
  ...SPEC_SUPPORTED_HOST,
  loadCpuInfoText: () => Promise.resolve(SPEC_NO_AVX2_CPU_INFO_TEXT),
};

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
      youngVersions: [],
      youngFixes: [],
      waitingFixes: [],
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
    const input = {
      options: { 'global': true, 'compiler': null, 'allow-young': false, 'bin': null, 'yes': true, 'from': null },
      positionals: [],
    };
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
        fix: `Name one of them, such as \`bell add -g --bin http --yes --registry ${registry.url} @acme/http@1.2.0\`.`,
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

  it.each([
    { title: 'Linux on arm64', host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' } },
    { title: 'a Mac with an Intel processor', host: SPEC_INTEL_MAC_HOST },
    { title: 'Windows on x86-64', host: SPEC_WINDOWS_HOST },
  ])('makes no link on $title, and names the call that runs the program in Docker', async ({ host }) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile, migrateFile], host: host });
    const { context, registry } = published;
    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(error.code).toBe('host-unsupported');
    // No other program to keep, since this machine gets none.
    expect(error.fix).toBe(
      `\`bell x --bin http --registry ${registry.url} @acme/http\` runs the proved file of http in Docker. Build the program from its source at ${registry.url}/packages/acme__http/versions/1.2.0/files to run it on this machine.`,
    );
    expect(await listRecordNames(published)).toEqual([]);
  });

  it.each([
    { title: 'x86-64 Linux without AVX2, which Docker shares', isServed: true, host: oldLinuxHost },
    { title: 'a machine whose file is withheld', isServed: false, host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' } },
  ])('names no call of bell x on $title', async ({ host, isServed }) =>
  {
    const { context } = await setUpSpecPublishedPackage({
      files: [migrateFile],
      programs: isServed ? [migrateFile.program] : [withheldMigrate],
      host: host,
    });
    const error = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(error.fix).not.toContain('bell x');
  });

  it.each([
    { title: 'without a listed toolchain', host: SPEC_MAC_HOST, code: 'toolchain-not-found' },
    {
      title: 'without a Python',
      host: { ...SPEC_MAC_HOST, loadPythonProbe: () => Promise.resolve({ kind: 'missing' as const }) },
      code: 'host-unsupported',
    },
  ])('names the call that runs a young program in Docker on a Mac $title', async ({ host, code }) =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      files: [httpFile],
      versionFields: SPEC_YOUNG_FIELDS,
      host: host,
    });
    const error = getSpecError(
      await addSpecPrograms({ context: context, argument: '@acme/http@1.2.0', allowYoung: true }),
    );

    expect(error.code).toBe(code);
    expect(error.fix).toContain(
      `\`bell x --allow-young --bin http --registry ${registry.url} @acme/http@1.2.0\` runs the proved file of http in Docker.`,
    );
  });
});

describe('a young version with bell add -g', () =>
{
  it('waits without the option, and names the whole call that takes it', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      files: [httpFile],
      versionFields: SPEC_YOUNG_FIELDS,
    });

    expect(getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'http' })))
      .toMatchObject({
        code: 'release-age-unmet',
        fix:
          `Run the command again after 2026-01-03T21:00:00.000Z, in 3 days. Or do not wait: run \`bell add -g --allow-young --bin http --yes --registry ${registry.url} @acme/http\`.`,
      });
  });

  it('keeps every other option of the command in the call that takes it', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      files: [httpFile],
      host: SPEC_MAC_HOST,
      versionFields: SPEC_YOUNG_FIELDS,
    });
    const otherWords = listSpecOptionWords('add -g');
    const run = await runSpecBellInContext(context, ['--json', 'add', '-g', ...otherWords, '@acme/http']);
    const { error } = JSON.parse(run.stdout) as { error: BellError; };

    expect(error.code).toBe('release-age-unmet');
    expect(error.fix.split(' ')).toEqual(expect.arrayContaining([...otherWords, '--allow-young', registry.url]));
  });

  it('is kept with the option, answered as young, and named with the option by each call an error suggests', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      files: [buildSpecVersionFile('bell', '1.2.0'), httpFile],
      versionFields: SPEC_YOUNG_FIELDS,
    });
    const taken = getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http', allowYoung: true }));
    const unconfirmed = getSpecError(
      await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'http', allowYoung: true, yes: false }),
    );
    const run = await runSpecBellInContext(
      context,
      ['--json', 'add', '-g', '--allow-young', '--yes', '--bin', 'http', '@acme/http'],
    );

    expect(taken.fix).toContain(`\`bell x --allow-young --bin bell --registry ${registry.url} @acme/http\``);
    expect(taken.fix).toContain('--allow-young --bin http ');
    expect(unconfirmed.fix).toContain(
      `\`bell add -g --allow-young --bin http --yes --registry ${registry.url} @acme/http\``,
    );
    expect(JSON.parse(run.stdout)).toMatchObject({
      ok: true,
      result: {
        outcome: 'added',
        youngVersions: [{ name: 'acme__http', version: '1.2.0', publishedAt: SPEC_YOUNG_FIELDS.publishedAt }],
      },
    });
    expect(await runSpecShell(context, 'http')).toBe('http 1.2.0');
  });

  it('stays kept without the option while it is young, and ends as any other once it is yanked', async () =>
  {
    const content = { files: [httpFile], versionFields: SPEC_YOUNG_FIELDS };
    const published = await setUpSpecPublishedPackage(content);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', allowYoung: true }));

    for (const argument of ['@acme/http', '@acme/http@1.2.0'])
    {
      expect(getSpecValue(await addSpecPrograms({ context: published.context, argument: argument, yes: false })))
        .toMatchObject({ outcome: 'unchanged', youngVersions: [{ name: 'acme__http', version: '1.2.0' }] });
    }

    published.republish({ ...content, versionFields: { ...SPEC_YOUNG_FIELDS, yank: SPEC_YANK } });

    expect(getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' })).code).toBe(
      'version-yanked',
    );
  });

  it('stays with the young version below it, and takes no other young one', async () =>
  {
    const keptIo = { version: '1.0.0', ...SPEC_YOUNG_FIELDS };
    const published = await setUpSpecPublishedPackage(buildSpecContentAboveIo(httpFile, [keptIo]));
    const { context } = published;

    expect(getSpecError(await addSpecPrograms({ context: context, argument: '@acme/http' })).fix).toContain(
      'Or do not wait: run `bell add -g --allow-young --yes ',
    );
    expect(getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', allowYoung: true })))
      .toMatchObject({ outcome: 'added' });

    published.republish(buildSpecContentAboveIo(httpFile, [keptIo, { version: '1.1.0', ...SPEC_YOUNG_FIELDS }]));

    expect(getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }))).toMatchObject({
      outcome: 'unchanged',
      youngVersions: [{ name: 'acme__io', version: '1.0.0' }],
    });
  });

  it.each([
    {
      title: 'the call that takes a young newer version with the option',
      allowYoung: true,
      publishedAt: SPEC_YOUNG_FIELDS.publishedAt,
      notice: 'bell add -g --allow-young --bin http',
      versionText: '@1.3.0',
    },
    {
      title: 'the update for a newer version that is old enough with the option',
      allowYoung: true,
      publishedAt: '2025-12-01T00:00:00.000Z',
      notice: 'bell update -g',
      versionText: '',
    },
    {
      title: 'no young newer version without the option',
      allowYoung: false,
      publishedAt: SPEC_YOUNG_FIELDS.publishedAt,
      notice: null,
      versionText: '',
    },
  ])('stays at the kept version, and names $title', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'http' }));
    published.republish({
      files: [httpFile, newHttpFile],
      programs: [httpFile.program],
      otherVersions: [{ ...newVersion, publishedAt: testCase.publishedAt }],
    });

    const result = getSpecValue(
      await addSpecPrograms({
        context: published.context,
        argument: '@acme/http',
        bin: 'http',
        allowYoung: testCase.allowYoung,
      }),
    );

    expect(result).toMatchObject({ outcome: 'unchanged', version: '1.2.0' });
    expect(listSpecNoticeTexts(published.reportedEvents)).toEqual(
      testCase.notice === null
        ? []
        : [
          `@acme/http stays at the kept version 1.2.0; \`${testCase.notice} --registry ${published.registry.url} @acme/http${testCase.versionText}\` moves it to 1.3.0`,
        ],
    );
  });
});

describe('bell add -g of a package with a security advisory', () =>
{
  it.each(['@acme/http', '@acme/http@1.2.0'])('keeps the young fix of %s and names it once', async (argument) =>
  {
    const published = await setUpSpecPublishedPackage(buildSpecYoungFixContent(httpFile));
    const run = await runSpecBellInContext(published.context, ['--json', 'add', '-g', '--yes', argument]);

    expect(getSpecRunResult(run)).toMatchObject({
      outcome: 'added',
      version: '1.2.0',
      youngVersions: [{ name: 'acme__http', version: '1.2.0', ...SPEC_YOUNG_FIELDS }],
      youngFixes: [specYoungFix],
      waitingFixes: [],
    });
    expect(run.stderr.split(SPEC_YOUNG_FIX_LINE)).toHaveLength(2);
    expect(run.stderr).toContain(
      `{"kind":"notice","text":"Skips the minimum release age: ${SPEC_YOUNG_FIX_LINE}"}\n`,
    );
  });

  it('suggests no --allow-young for a young fix', async () =>
  {
    const bellFile = buildSpecVersionFile('bell', '1.2.0');
    const published = await setUpSpecPublishedPackage({
      ...buildSpecYoungFixContent(httpFile),
      files: [bellFile, httpFile],
    });
    const taken = getSpecError(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    expect(taken.fix).toContain(`\`bell x --bin bell --registry ${published.registry.url} @acme/http\``);
    expect(taken.fix).not.toContain('--allow-young');
  });

  it('keeps the affected version while its fix waits, and names the fix in the question and one notice', async () =>
  {
    const published = await setUpSpecPublishedPackage(buildSpecWaitingFixContent(httpFile));
    const person = buildSpecPerson('y');
    const result = getSpecValue(
      await addSpecPrograms({
        context: { ...published.context, askPerson: person.askPerson },
        argument: '@acme/http',
        yes: false,
      }),
    );

    expect(result).toMatchObject({ version: '1.2.0', youngFixes: [], waitingFixes: [specWaitingFix] });
    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toContain('Waiting fix     @acme/http 1.3.0 closes RATTLEBELL-2026-0001 (high).');
    expect(listSpecNoticeTexts(published.reportedEvents)).toEqual([
      `Waits for the minimum release age: ${SPEC_WAITING_FIX_LINE}`,
    ]);
  });

  it('takes a waiting fix of a kept package with --allow-young only where the call names the version', async () =>
  {
    const { context, registry, reportedEvents } = await setUpSpecPublishedPackage(
      buildSpecWaitingFixContent(httpFile),
    );

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', allowYoung: true })))
      .toMatchObject({ outcome: 'unchanged', version: '1.2.0' });
    expect(listSpecNoticeTexts(reportedEvents)).toContain(
      `@acme/http stays at the kept version 1.2.0; \`bell add -g --allow-young --registry ${registry.url} @acme/http@1.3.0\` moves it to 1.3.0`,
    );
    expect(getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http@1.3.0', allowYoung: true })))
      .toMatchObject({ outcome: 'updated', version: '1.3.0' });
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
    expect(error.fix).toContain('as in `bell add -g --bin http --yes @acme/http@1.2.0`.');
    expect(listSpecFileRequests(published.registry)).toEqual([]);
    expect(await listRecordNames(published)).toEqual([]);
    expect(await isPathPresent(context.commandFolderPath)).toBe(false);
  });
});

describe('a command name that is taken', () =>
{
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'leaves a namesake elsewhere on the PATH alone when only its group can execute it',
    async () =>
    {
      const { context } = await setUpSpecProgramFiles([httpFile]);
      const other = join(context.cwd, 'http');
      await writeFile(other, 'of the person');
      await chmod(other, 0o654);

      const result = getSpecValue(
        await addSpecPrograms({
          context: { ...context, env: { PATH: [context.cwd, context.commandFolderPath].join(delimiter) } },
          argument: '@acme/http',
        }),
      );

      expect(result.outcome).toBe('added');
      expect(await readFile(other, 'utf8')).toBe('of the person');
      expect(await runSpecShell(context, 'http')).toBe('http 1.2.0');
    },
  );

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
        skipWithoutPosixShell();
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
      env: { PATH: [published.context.commandFolderPath, published.context.cwd].join(delimiter) },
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
      content: { files: [httpFile], otherVersions: [{ ...newVersion, yank: SPEC_YANK }] },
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
      versionFields: { yank: SPEC_YANK },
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
    skipWithoutPosixShell();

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
    const pathVariable = ['/usr/bin', published.context.commandFolderPath].join(delimiter);
    const context = { ...published.context, env: { PATH: pathVariable } };
    const result = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(result.isCommandFolderOnPath).toBe(true);
    expect(drawSpecResult(addGlobalCommand, result).plain).not.toContain('PATH');
  });

  it('keeps a program with a local Mac compiler without saving the compiler choice', async () =>
  {
    const { context, proofSystem, published } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho local\n',
    });
    const compiler = await createSpecLocalCompiler();
    const args = ['-g', '--compiler', relative(context.cwd, compiler), '--json', '@acme/http'];
    const first = await runSpecBellInContext(context, ['add', ...args]);
    const refusal = getSpecRunError(first);

    expect(refusal.code).toBe('confirmation-required');
    expect(refusal.fix).toContain('--compiler');
    expect(refusal.fix).toContain(relative(context.cwd, compiler));
    expect(proofSystem.buildRuns).toEqual([]);

    const kept = await runSpecBellInContext(context, ['install', '--yes', ...args]);

    expect(getSpecRunResult(kept)).toMatchObject({
      compilerFolderPath: compiler,
      outcome: 'added',
      commands: [{ name: 'http', origin: 'built' }],
    });
    expect(kept.stderr).toContain(SPEC_LOCAL_COMMIT);
    expect(proofSystem.buildRuns).toMatchObject([{
      toolchain: { folderPath: compiler, integrities: null },
      mode: 'release',
    }]);
    expect(await runSpecShell(context, 'http')).toBe('local');

    const again = getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    expect(again.outcome).toBe('unchanged');
    const unused = await runSpecBellInContext(context, ['add', '-g', '--compiler', 'absent', '--json', '@acme/http']);

    expect(getSpecRunResult(unused)).toMatchObject({ outcome: 'unchanged' });
    expect(getSpecRunResult(unused)).not.toHaveProperty('compilerFolderPath');
    expect(proofSystem.buildRuns).toHaveLength(1);
    expect(await readFile(getSpecRecordPath(published, 'acme__http'), 'utf8')).not.toContain(compiler);
    const exported = await runSpecBellInContext(context, ['ls', '-g', '--export']);
    expect(exported.exitStatus).toBe(0);
    expect(exported.stdout).not.toContain(compiler);
    expect(published.registry.requests.map((request) => request.path).join('\n')).not.toContain('toolchain');
  });

  it('leaves a local Mac compiler unused when the registry serves the file', async () =>
  {
    const file = { ...httpFile, program: { ...httpFile.program, target: 'aarch64-darwin' as const } };
    const { context } = await setUpSpecPublishedPackage({ files: [file], host: SPEC_MAC_HOST });
    const run = await runSpecBellInContext(context, [
      'add',
      '-g',
      '--compiler',
      'absent',
      '--yes',
      '--json',
      '@acme/http',
    ]);

    expect(getSpecRunResult(run)).toMatchObject({ outcome: 'added', commands: [{ name: 'http', origin: 'proved' }] });
    expect(getSpecRunResult(run)).not.toHaveProperty('compilerFolderPath');
    expect(await runSpecShell(context, 'http')).toBe('http 1.2.0');
  });

  it('rejects a local Mac compiler missing its VERSION before keeping a program', async () =>
  {
    const { context, proofSystem, published } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho unused\n',
    });
    const compiler = await createSpecLocalCompiler({ VERSION: null });
    const run = await runSpecBellInContext(context, ['add', '-g', '--compiler', compiler, '--json', '@acme/http']);

    expect(getSpecRunError(run)).toMatchObject({ code: 'invalid-request' });
    expect(getSpecRunError(run).message).toContain('VERSION');
    expect(proofSystem.buildRuns).toEqual([]);
    expect(await listRecordNames(published)).toEqual([]);
    expect(await isPathPresent(getSpecCommandPath(context, 'http'))).toBe(false);
  });

  it.each(['add', 'update', 'outdated'])(
    'checks the host of a local Mac compiler for %s -g before any request',
    async (command) =>
    {
      const { context, registry } = await setUpSpecPublishedPackage({ files: [httpFile], host: SPEC_SUPPORTED_HOST });
      const args = [command, '-g', '--json', '@acme/http'];

      for (
        const [option, code] of [['--compiler=folder', 'host-unsupported'], ['--compiler=', 'invalid-request']] as const
      )
      {
        const error = getSpecRunError(await runSpecBellInContext(context, [...args, option]));
        expect(error.code).toBe(code);
        expect(error.message).toContain('--compiler');
      }

      expect(registry.requests).toEqual([]);
    },
  );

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
