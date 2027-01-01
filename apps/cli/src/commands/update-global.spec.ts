import { readdir, rm, writeFile } from 'node:fs/promises';
import { sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { answerBytes, answerRedirect } from '@rattlebell/child-process/spec-registry.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecProgramCheck,
  buildSpecVersionAdvisory,
  buildSpecWithheldProgram,
} from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { OutdatedGlobalResult } from './outdated-global.ts';
import type { UpdateGlobalResult } from './update-global.ts';

import { quoteShellArgument } from '../lib/shell-arguments.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { getSpecRunResult } from '../testing/bell-run.ts';
import { buildSpecPerson, listSpecNoticeTexts } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecProgramPlatform,
  buildSpecVersionFile,
  getSpecCommandPath,
  runSpecShell,
  stopAfterSpecRecord,
  updateSpecPrograms,
} from '../testing/kept-programs.ts';
import { createSpecLocalCompiler } from '../testing/local-compiler.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import {
  answerSpecPackage,
  buildSpecContentAboveIo,
  buildSpecWaitingFixContent,
  listSpecFileRequests,
  setUpSpecPublishedPackage,
  SPEC_WAITING_FIX_LINE,
  SPEC_YANK,
  SPEC_YOUNG_FIELDS,
  specWaitingFix,
} from '../testing/published-programs.ts';
import { outdatedGlobalCommand } from './outdated-global.ts';
import { updateGlobalCommand } from './update-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');
const newServeFile = buildSpecVersionFile('serve', '1.3.0');
const candidateFile = buildSpecVersionFile('http', '2.0.0-rc.1');
const releaseFile = buildSpecVersionFile('http', '2.0.0');

const candidateVersion = { version: '2.0.0-rc.1', platform: buildSpecProgramPlatform([candidateFile]) };

type SpecUpdate = UpdateGlobalResult['packages'][number];

const updateOnly = async (context: CommandContext, options: { yes?: boolean; } = {}): Promise<SpecUpdate> =>
{
  const [update, ...others] = getSpecValue(await updateSpecPrograms({ context: context, ...options })).packages;

  if (update === undefined || others.length > 0)
  {
    throw new Error('The spec keeps one package.');
  }

  return update;
};

const getFailure = (update: SpecUpdate): Extract<SpecUpdate, { outcome: 'failed'; }>['error'] =>
{
  if (update.outcome !== 'failed')
  {
    throw new Error(`Expected a failure, got ${JSON.stringify(update)}`);
  }

  return update.error;
};

// 1.2.0 with http and migrate, then 1.3.0 beside it with http and serve.
const firstContent = { files: [httpFile, migrateFile] };
const secondContent = {
  files: [newHttpFile, newServeFile],
  programs: [httpFile.program, migrateFile.program],
  otherVersions: [{ version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile, newServeFile]) }],
};

describe('bell update -g', () =>
{
  it('moves every program of a package to the newest version, whose new program appears and whose lost one goes', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const { context } = published;

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http@1.2.0' }));
    published.republish(secondContent);

    expect(await updateOnly(context)).toEqual({
      outcome: 'updated',
      name: 'acme__http',
      previousVersion: '1.2.0',
      version: '1.3.0',
      youngFixes: [],
      waitingFixes: [],
      commands: [
        { name: 'http', path: getSpecCommandPath(context, 'http'), origin: 'proved', integrity: newHttpFile.integrity },
        {
          name: 'serve',
          path: getSpecCommandPath(context, 'serve'),
          origin: 'proved',
          integrity: newServeFile.integrity,
        },
      ],
      removedCommands: ['migrate'],
    });
    expect(await readdir(context.commandFolderPath)).toEqual(['http', 'serve']);
    expect(await runSpecShell(context, 'http; serve')).toBe('http 1.3.0\nserve 1.3.0');
  });

  it.each([
    {
      title: 'an older release',
      content: { files: [httpFile, candidateFile], programs: [httpFile.program], otherVersions: [candidateVersion] },
    },
    {
      title: 'prereleases alone',
      content: {
        files: [candidateFile],
        versionFields: candidateVersion,
        otherVersions: [{ version: '2.0.0-rc.2' }],
      },
    },
  ])('leaves a package at the prerelease it was added with beside $title', async ({ content }) =>
  {
    const { context } = await setUpSpecPublishedPackage(content);

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http@2.0.0-rc.1' }));

    expect(await updateOnly(context)).toMatchObject({ outcome: 'unchanged', version: '2.0.0-rc.1' });
    expect(await runSpecShell(context, 'http')).toBe('http 2.0.0-rc.1');
  });

  it.each([
    {
      title: 'up to the release after it',
      newContent: {
        files: [httpFile, releaseFile],
        programs: [httpFile.program],
        otherVersions: [candidateVersion, {
          version: '2.0.0',
          platform: buildSpecProgramPlatform([releaseFile]),
        }],
      },
      version: '2.0.0',
    },
    {
      title: 'down to an older release once it is yanked',
      newContent: {
        files: [httpFile],
        otherVersions: [{ ...candidateVersion, yank: SPEC_YANK }],
      },
      version: '1.2.0',
    },
  ])('moves a package from its prerelease $title', async ({ newContent, version }) =>
  {
    const published = await setUpSpecPublishedPackage({
      files: [httpFile, candidateFile],
      programs: [httpFile.program],
      otherVersions: [candidateVersion],
    });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@2.0.0-rc.1' }));
    published.republish(newContent);

    expect(await updateOnly(published.context)).toMatchObject({
      outcome: 'updated',
      previousVersion: '2.0.0-rc.1',
      version: version,
    });
    expect(await runSpecShell(published.context, 'http')).toBe(`http ${version}`);
  });

  it('names the command that takes a version by its name where only prereleases and a yanked version are left', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [candidateFile], versionFields: candidateVersion });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@2.0.0-rc.1' }));
    published.republish({
      files: [candidateFile],
      versionFields: { ...candidateVersion, yank: SPEC_YANK },
      otherVersions: [{ version: '2.0.0-rc.2' }],
    });

    const error = getFailure(await updateOnly(published.context));

    expect(error.code).toBe('version-unsatisfied');
    expect(error.fix).toBe(
      `Run \`bell add -g --registry ${published.registry.url} @acme/http@<version>\` to take another version; \`bell info @acme/http\` lists them.`,
    );
    expect(await runSpecShell(published.context, 'http')).toBe('http 2.0.0-rc.1');
  });

  it('fails a package whose kept version it could not look up, in the place of a move to an older one', async () =>
  {
    const dependentVersion = {
      version: '2.0.0-rc.1',
      dependencies: { acme__io: '^1.0.0' },
      platform: [buildSpecProgramCheck([{ dependencies: { acme__io: '1.0.0' }, programs: [candidateFile.program] }])],
    };
    const content = {
      files: [httpFile, candidateFile],
      programs: [httpFile.program],
      otherVersions: [dependentVersion],
    };
    const ioAnswers = answerSpecPackage('acme__io', [{ version: '1.0.0' }]);
    const published = await setUpSpecPublishedPackage({ ...content, answers: ioAnswers });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@2.0.0-rc.1' }));
    published.republish({
      ...content,
      answers: Object.fromEntries(Object.keys(ioAnswers).map((path) => [path, answerRedirect('http://127.0.0.1:1/')])),
    });

    expect(await updateOnly(published.context)).toMatchObject({ outcome: 'failed' });
    expect(await runSpecShell(published.context, 'http')).toBe('http 2.0.0-rc.1');
  });

  it('moves a named program alone', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'http' }));
    published.republish(secondContent);

    expect(await updateOnly(published.context)).toMatchObject({ outcome: 'updated', removedCommands: [] });
    expect(await readdir(published.context.commandFolderPath)).toEqual(['http']);
  });

  it('fails a package whose newest version has none of its named programs, and changes nothing', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', bin: 'migrate' }));
    published.republish(secondContent);

    expect(getFailure(await updateOnly(published.context))).toEqual({
      code: 'program-not-found',
      message: '@acme/http 1.3.0 has none of the programs the package is kept with (migrate). It has http, serve.',
      fix:
        `Keep one of them, such as with \`bell add -g --bin http --registry ${published.registry.url} @acme/http@1.3.0\`, or run \`bell remove -g @acme/http\`. Until then the commands stay as they are.`,
    });
    expect(await runSpecShell(published.context, 'migrate')).toBe('migrate 1.2.0');
  });

  it('asks once for the new version, and nothing for one that is up to date', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    expect(await updateOnly(context, { yes: false })).toMatchObject({ outcome: 'unchanged', version: '1.2.0' });
    expect(person.questions).toEqual([]);

    published.republish(secondContent);

    expect(await updateOnly(context, { yes: false })).toMatchObject({ outcome: 'updated' });
    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toContain('Code of @acme/http 1.3.0');
  });

  it('fails a package nobody agreed to, names the call that passes, and leaves its commands', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(secondContent);

    const error = getFailure(await updateOnly(published.context, { yes: false }));

    expect(error.code).toBe('confirmation-required');
    expect(error.fix).toContain(`as in \`bell update -g --yes --registry ${published.registry.url} @acme/http\`.`);
    expect(await runSpecShell(published.context, 'http; migrate')).toBe('http 1.2.0\nmigrate 1.2.0');
  });

  it('takes the programs of a new combination of the same version only once somebody agrees to them', async () =>
  {
    const oldSet = { dependencies: { acme__io: '1.0.0' }, programs: [httpFile.program] };
    const combinedFile = buildSpecVersionFile('http', '1.2.0-with-io-1.1.0');
    const newSet = { dependencies: { acme__io: '1.1.0' }, programs: [combinedFile.program] };
    const dependencies = { acme__io: '^1.0.0' };
    const published = await setUpSpecPublishedPackage({
      files: [httpFile],
      versionFields: { dependencies: dependencies, platform: [buildSpecProgramCheck([oldSet])] },
      answers: answerSpecPackage('acme__io', [{ version: '1.0.0' }]),
    });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({
      files: [httpFile, combinedFile],
      versionFields: { dependencies: dependencies, platform: [buildSpecProgramCheck([oldSet, newSet])] },
      answers: answerSpecPackage('acme__io', [{ version: '1.0.0' }, { version: '1.1.0' }]),
    });

    // Nobody is there to answer for the other file.
    expect(getFailure(await updateOnly(published.context, { yes: false })).code).toBe('confirmation-required');
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');

    expect(await updateOnly(published.context)).toMatchObject({
      outcome: 'updated',
      previousVersion: '1.2.0',
      version: '1.2.0',
    });
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0-with-io-1.1.0');
  });

  it('asks before it moves a command to another file of the kept version, and says that the files changed', async () =>
  {
    const laterFile = buildSpecVersionFile('http', '1.2.0-listed-later');
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({ files: [laterFile] });

    expect(getFailure(await updateOnly(published.context, { yes: false })).code).toBe('confirmation-required');
    expect(listSpecFileRequests(published.registry)).toHaveLength(1);
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');

    expect(await updateOnly(context, { yes: false })).toMatchObject({ outcome: 'updated', version: '1.2.0' });
    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toContain('The program files of this version changed since you agreed to run it');
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0-listed-later');

    // The yes is kept with the file, so nobody has to be there for it again.
    await rm(published.programsFolderPath, { recursive: true });
    published.republish({ files: [httpFile] });

    expect(getFailure(await updateOnly(published.context, { yes: false })).code).toBe('confirmation-required');

    published.republish({ files: [laterFile] });

    expect(await updateOnly(published.context, { yes: false })).toMatchObject({ outcome: 'updated' });
    expect(person.questions).toHaveLength(1);
  });

  it('fails a package whose new program finds its name taken, and leaves the old links', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(secondContent);
    await writeFile(getSpecCommandPath(published.context, 'serve'), 'of the person');

    const error = getFailure(await updateOnly(published.context));

    expect(error.code).toBe('command-taken');
    expect(error.message).toContain(
      `serve (something else stands at ${getSpecCommandPath(published.context, 'serve')})`,
    );
    // It is kept with every program, so --bin alone would change nothing.
    expect(error.fix).toBe(
      `Remove or rename the other command, then run the same command again. Or keep http alone: run \`bell remove -g @acme/http\`, then \`bell add -g --bin http --registry ${published.registry.url} @acme/http@1.3.0\`.`,
    );
    expect(await runSpecShell(published.context, 'http; migrate')).toBe('http 1.2.0\nmigrate 1.2.0');
    expect(listSpecFileRequests(published.registry)).toHaveLength(2);
  });

  it.each([
    {
      title: 'a failed download',
      answerFile: answerRedirect('http://127.0.0.1:1/'),
      code: 'registry-unreachable',
    },
    {
      title: 'a file of another SHA-256',
      answerFile: answerBytes(Buffer.from('#!/bin/sh\necho evil 1.3.0\n')),
      code: 'integrity-mismatch',
    },
  ])('keeps the old commands after $title', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({
      files: [],
      programs: [httpFile.program],
      answers: { [newHttpFile.program.path]: testCase.answerFile },
      otherVersions: [{ version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) }],
    });

    expect(getFailure(await updateOnly(published.context)).code).toBe(testCase.code);
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });

  it('names a block of the kept program, and how its command goes', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({
      files: [],
      programs: [buildSpecWithheldProgram({ name: 'http', cause: { kind: 'blocked', message: 'It mines coins.' } })],
    });

    const error = getFailure(await updateOnly(published.context));

    expect(error.message).toContain('The registry took back the program http');
    expect(error.fix).toContain('The command http stays as it is until `bell remove -g @acme/http`.');
  });

  it('finishes what a stop between the record and the links left open', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(secondContent);
    getFailure(await updateOnly(stopAfterSpecRecord(published.context)));

    // The old command still runs under the new record.
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
    expect(await updateOnly(published.context)).toMatchObject({ outcome: 'updated', previousVersion: '1.3.0' });
    expect(await runSpecShell(published.context, 'http; serve')).toBe('http 1.3.0\nserve 1.3.0');
  });

  it('updates each package for itself, exits with 1 for one that failed, and shows both', async () =>
  {
    const ioFile = buildSpecVersionFile('io', '1.0.0');
    const published = await setUpSpecPublishedPackage({
      files: [httpFile, ioFile],
      programs: [httpFile.program],
      answers: answerSpecPackage('acme__io', [{ version: '1.0.0', platform: buildSpecProgramPlatform([ioFile]) }]),
    });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/io' }));

    // A record nobody can read touches neither its neighbour nor the run.
    await breakSpecRecord(published, 'acme__http');

    const run = await runSpecBellInContext(published.context, ['update', '-g', '--yes']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout.replaceAll(getSpecCommandPath(published.context, 'io'), '/bin/io')).toMatch(
      /^Could not update @acme\/http\n {2}The record of .+ is broken: it is not JSON\.\n {2}Delete .+\n@acme\/io 1\.0\.0 is up to date\n {2}io {2}proved {2}\/bin\/io\n$/u,
    );
    expect((await runSpecBellInContext(published.context, ['update', '-g', '@acme/io'])).exitStatus).toBe(0);
  });

  it('lets a package take a name that the one before it gave away', async () =>
  {
    const ioFile = buildSpecVersionFile('io', '1.0.0');
    const newIoFile = buildSpecVersionFile('io', '1.1.0');
    const oldIo = { version: '1.0.0', platform: buildSpecProgramPlatform([ioFile]) };
    const newMigrateFile = buildSpecVersionFile('migrate', '1.1.0');
    const newIo = { version: '1.1.0', platform: buildSpecProgramPlatform([newIoFile, newMigrateFile]) };
    const published = await setUpSpecPublishedPackage({
      files: [httpFile, migrateFile, ioFile],
      programs: [httpFile.program, migrateFile.program],
      answers: answerSpecPackage('acme__io', [oldIo]),
    });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/io' }));
    published.republish({
      ...secondContent,
      files: [...secondContent.files, newIoFile, newMigrateFile],
      answers: answerSpecPackage('acme__io', [oldIo, newIo]),
    });

    const { packages } = getSpecValue(await updateSpecPrograms({ context: published.context }));

    expect(packages.map((update) => update.outcome)).toEqual(['updated', 'updated']);
    expect(await runSpecShell(published.context, 'migrate')).toBe('migrate 1.1.0');
  });

  it('refuses a name nothing is kept of before anything starts', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    const requestCount = published.registry.requests.length;

    const names = ['@acme/http', '@acme/other'];

    expect(getSpecError(await updateSpecPrograms({ context: published.context, names: names }))).toEqual({
      code: 'not-found',
      message: 'No program of @acme/other is kept; the kept packages are: @acme/http.',
      fix:
        'Run `bell update -g [--compiler <folder>] [--dry-run] [--yes] [<name>...]` again with only names of kept packages: @acme/http.',
    });
    expect(published.registry.requests).toHaveLength(requestCount);
  });

  it('succeeds where nothing is kept, and says so', async () =>
  {
    const { context } = await setUpSpecPublishedPackage(firstContent);
    const result = getSpecValue(await updateSpecPrograms({ context: context }));

    expect(result).toEqual({ isDryRun: false, packages: [] });
    expect(drawSpecResult(updateGlobalCommand, result).plain).toBe(
      'No programs are kept. `bell add -g <name>` keeps those of a package\n',
    );
  });

  it('fails a package of another registry, and names the registry that updates it', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));

    const error = getFailure(await updateOnly({ ...published.context, registryUrl: DEFAULT_REGISTRY_URL }));

    expect(error.code).toBe('registry-mismatch');
    expect(error.fix).toBe(
      `To take it from ${DEFAULT_REGISTRY_URL}, run \`bell remove -g @acme/http\` first, then \`bell add -g @acme/http\`. To update it where it is, run \`bell update -g --registry ${published.registry.url} @acme/http\`.`,
    );
  });

  it('leaves a package at the young version it was kept at, until a newer one is old enough', async () =>
  {
    const oldVersion = { version: '1.1.0', platform: buildSpecProgramPlatform([httpFile]) };
    const newVersion = { version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile]) };
    const buildContent = (newerVersions: (typeof newVersion)[]): Parameters<typeof setUpSpecPublishedPackage>[0] =>
    {
      return {
        files: [httpFile, newHttpFile],
        programs: [httpFile.program],
        versionFields: SPEC_YOUNG_FIELDS,
        otherVersions: [oldVersion, ...newerVersions],
      };
    };
    const published = await setUpSpecPublishedPackage(buildContent([]));
    const kept = { outcome: 'unchanged', version: '1.2.0' };

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', allowYoung: true }));

    expect(await updateOnly(published.context, { yes: false })).toMatchObject(kept);

    published.republish(buildContent([{ ...newVersion, ...SPEC_YOUNG_FIELDS }]));

    expect(await updateOnly(published.context)).toMatchObject(kept);

    published.republish(buildContent([newVersion]));

    expect(await updateOnly(published.context)).toMatchObject({ outcome: 'updated', version: '1.3.0' });
  });

  it.each([
    {
      title: 'back to an older version once the young one is yanked',
      otherVersions: [{ version: '1.1.0', platform: buildSpecProgramPlatform([migrateFile]) }],
      update: { outcome: 'updated', version: '1.1.0' },
    },
    {
      title: 'nowhere, and fails, where the yanked young one is the only one',
      otherVersions: [],
      update: { outcome: 'failed', error: { code: 'version-yanked' } },
    },
  ])('moves a package $title', async ({ otherVersions, update }) =>
  {
    const content = { files: [httpFile, migrateFile], programs: [httpFile.program], otherVersions: otherVersions };
    const published = await setUpSpecPublishedPackage({ ...content, versionFields: SPEC_YOUNG_FIELDS });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', allowYoung: true }));
    published.republish({ ...content, versionFields: { ...SPEC_YOUNG_FIELDS, yank: SPEC_YANK } });

    expect(await updateOnly(published.context)).toMatchObject(update);
  });

  it('keeps the young package below a kept version, and takes no other young one', async () =>
  {
    const keptIo = { version: '1.0.0', ...SPEC_YOUNG_FIELDS };
    const published = await setUpSpecPublishedPackage(buildSpecContentAboveIo(httpFile, [keptIo]));

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', allowYoung: true }));
    published.republish(buildSpecContentAboveIo(httpFile, [keptIo, { version: '1.1.0', ...SPEC_YOUNG_FIELDS }]));

    expect(await updateOnly(published.context, { yes: false })).toMatchObject({ outcome: 'unchanged' });
  });

  it('names no call that takes a young version, since the update takes none', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish({
      files: [],
      versionFields: { yank: SPEC_YANK },
      otherVersions: [{ version: '1.3.0', ...SPEC_YOUNG_FIELDS }],
    });

    const error = getFailure(await updateOnly(published.context));

    expect(error.code).toBe('release-age-unmet');
    expect(error.fix).toBe('Run the command again after 2026-01-03T21:00:00.000Z, in 3 days.');
  });

  it('brings back the commands after somebody deleted the program store', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    await rm(published.programsFolderPath, { recursive: true });

    expect(await updateOnly(published.context, { yes: false })).toMatchObject({ outcome: 'updated' });
    expect(await runSpecShell(published.context, 'http')).toBe('http 1.2.0');
  });

  it('builds nothing on a Mac with nothing new, and says that the program is tested, not proved', async () =>
  {
    const { context, proofSystem } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho built\n',
    });

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));

    const result = getSpecValue(await updateSpecPrograms({ context: context }));

    expect(result.packages).toMatchObject([{ outcome: 'unchanged' }]);
    expect(proofSystem.buildRuns).toHaveLength(1);
    expect(drawSpecResult(updateGlobalCommand, result).plain).toContain('http  tested, not proved  ');
  });
});

describe('bell update -g --dry-run', () =>
{
  it('names each command the update would leave, what it would remove, and the question it would ask', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const { context } = published;

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    published.republish(secondContent);

    const result = getSpecValue(await updateSpecPrograms({ context: context, dryRun: true, yes: false }));

    expect(result).toEqual({
      isDryRun: true,
      packages: [{
        outcome: 'updated',
        name: 'acme__http',
        previousVersion: '1.2.0',
        version: '1.3.0',
        youngFixes: [],
        waitingFixes: [],
        commands: [
          {
            name: 'http',
            path: getSpecCommandPath(context, 'http'),
            origin: 'proved',
            integrity: newHttpFile.integrity,
            change: 'updated',
          },
          {
            name: 'serve',
            path: getSpecCommandPath(context, 'serve'),
            origin: 'proved',
            integrity: newServeFile.integrity,
            change: 'added',
          },
        ],
        removedCommands: ['migrate'],
        needsConfirmation: true,
      }],
    });

    const drawn = drawSpecResult(updateGlobalCommand, result);
    const commandFolderPrefix = `${context.commandFolderPath}${sep}`;

    expect(drawn.person.replaceAll(commandFolderPrefix, '/bin/')).toBe(`
  ✓ An update would move @acme/http 1.2.0 → 1.3.0
    It would remove migrate
    It would ask whether to allow code of @acme/http 1.3.0, unless the call holds --yes

    http    proved   /bin/http    updated
    serve   proved   /bin/serve   added

  Next   b update -g @acme/http
`);
    expect(drawn.plain.replaceAll(commandFolderPrefix, '/bin/')).toBe(
      `An update would move @acme/http 1.2.0 → 1.3.0
  It would remove migrate
  It would ask whether to allow code of @acme/http 1.3.0, unless the call holds \`--yes\`
  http   proved  /bin/http   updated
  serve  proved  /bin/serve  added
`,
    );
  });

  it('foresees no question with --yes or with approval for every file on this route', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const { context } = published;
    const loadNeedsConfirmation = async (yes: boolean): Promise<unknown> =>
    {
      const { packages } = getSpecValue(await updateSpecPrograms({ context: context, dryRun: true, yes: yes }));

      return packages.map((update) => 'needsConfirmation' in update ? update.needsConfirmation : null);
    };

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    published.republish(secondContent);

    expect(await loadNeedsConfirmation(true)).toEqual([false]);
    expect(await loadNeedsConfirmation(false)).toEqual([true]);

    const version = {
      registryUrl: context.registryUrl,
      name: packageNameSchema.parse('acme__http'),
      version: versionSchema.parse('1.3.0'),
    };
    const files = { programs: [newHttpFile.integrity, newServeFile.integrity], sources: [] };

    getSpecValue(await context.approvals.saveApproval(version, files, 'container'));
    expect(await loadNeedsConfirmation(false)).toEqual([true]);
    getSpecValue(
      await context.approvals.saveApproval(version, { programs: [newHttpFile.integrity], sources: [] }, 'native'),
    );
    expect(await loadNeedsConfirmation(false)).toEqual([true]);
    getSpecValue(await context.approvals.saveApproval(version, files, 'native'));
    expect(await loadNeedsConfirmation(false)).toEqual([false]);
  });

  it('exits with 1 where the update would fail, with its error, and with 0 where it would change something', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(secondContent);

    expect((await runSpecBellInContext(published.context, ['update', '-g', '--dry-run'])).exitStatus).toBe(0);

    await writeFile(getSpecCommandPath(published.context, 'serve'), 'of the person');

    const run = await runSpecBellInContext(published.context, ['update', '-g', '--dry-run']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toContain('An update of @acme/http would fail\n  @acme/http 1.3.0 needs command names');
  });

  it('says what the update would leave alone in the place of a lost command', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const migratePath = getSpecCommandPath(published.context, 'migrate');

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(secondContent);
    await rm(migratePath);
    await writeFile(migratePath, 'of the person');
    getSpecValue(await updateSpecPrograms({ context: published.context, dryRun: true }));

    expect(published.reportedEvents).toContainEqual({
      kind: 'notice',
      text: `bell would leave ${migratePath} as it is, since it is no link of bell any more`,
    });
  });

  it('uses a local Mac compiler for an update and checks it in both previews without building', async () =>
  {
    const { published, context, proofSystem } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho local\n',
    });
    const compiler = await createSpecLocalCompiler();
    const options = ['-g', '--compiler', compiler, '--json', '@acme/http'];

    const first = await runSpecBellInContext(context, ['add', '--yes', ...options]);
    expect(first.exitStatus, first.stdout).toBe(0);
    await rm(published.programsFolderPath, { recursive: true });

    const bad = await createSpecLocalCompiler({ VERSION: null });
    const invalid = await runSpecBellInContext(context, ['update', '-g', '--dry-run', '--json', '--compiler', bad]);

    expect(invalid.exitStatus).toBe(1);
    expect(getSpecRunResult(invalid)).toMatchObject({
      packages: [{ outcome: 'failed', error: { code: 'invalid-request' } }],
    });

    const preview = await runSpecBellInContext(context, ['update', '--dry-run', ...options]);
    const outdated = await runSpecBellInContext(context, ['outdated', ...options]);
    const commands = [{ name: 'http', origin: 'built', change: 'restored', integrity: null }];

    const planned = getSpecRunResult<UpdateGlobalResult>(preview);
    const listed = getSpecRunResult<OutdatedGlobalResult>(outdated);
    const next = `update -g --compiler ${quoteShellArgument(compiler)} @acme/http`;

    expect(planned).toMatchObject({
      isDryRun: true,
      packages: [{ outcome: 'updated', compilerFolderPath: compiler, commands: commands, needsConfirmation: false }],
    });
    expect(listed).toMatchObject({
      packages: [{ kind: 'outdated', compilerFolderPath: compiler, hasUpdate: true, commands: commands }],
    });
    expect(drawSpecResult(updateGlobalCommand, planned).person).toContain(next);
    expect(drawSpecResult(outdatedGlobalCommand, listed).person).toContain(next);
    expect(proofSystem.buildRuns).toHaveLength(1);
    const update = await runSpecBellInContext(context, ['update', ...options]);

    expect(getSpecRunResult(update)).toMatchObject({
      isDryRun: false,
      packages: [{ outcome: 'updated', compilerFolderPath: compiler, commands: [{ origin: 'built' }] }],
    });
    expect(proofSystem.buildRuns).toHaveLength(2);
    expect(proofSystem.buildRuns[1]?.toolchain.folderPath).toBe(compiler);
    expect(await runSpecShell(context, 'http')).toBe('local');
    expect(published.registry.requests.map((request) => request.path).join('\n')).not.toContain('toolchain');
  });

  it('builds nothing on a Mac, and says that what the update would build is tested, not proved', async () =>
  {
    const { published, context, proofSystem } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho built\n',
    });

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    await rm(published.programsFolderPath, { recursive: true });

    const result = getSpecValue(await updateSpecPrograms({ context: context, dryRun: true, yes: false }));

    // Nobody knows the file of a build before it.
    expect(result.packages).toMatchObject([{
      outcome: 'updated',
      commands: [{ name: 'http', origin: 'built', integrity: null, change: 'restored' }],
      needsConfirmation: false,
    }]);
    expect(proofSystem.buildRuns).toHaveLength(1);
    expect(drawSpecResult(updateGlobalCommand, result).plain).toMatch(/http {2}tested, not proved {2}\S+ {2}restored/u);
    expect(await updateOnly(context)).toMatchObject({ outcome: 'updated', commands: [{ origin: 'built' }] });
    expect(proofSystem.buildRuns).toHaveLength(2);
  });

  it('fails on a Mac for what would stop the build, such as a missing Python', async () =>
  {
    const { published, context } = await setUpSpecMacPackage({
      file: httpFile,
      builtText: '#!/bin/sh\necho built\n',
    });

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    await rm(published.programsFolderPath, { recursive: true });

    const bareContext: CommandContext = {
      ...context,
      host: { ...context.host, loadPythonProbe: () => Promise.resolve({ kind: 'missing' }) },
    };
    const foreseen = getSpecValue(await updateSpecPrograms({ context: bareContext, dryRun: true }));

    expect(foreseen.packages).toMatchObject([{ outcome: 'failed', error: { code: 'host-unsupported' } }]);
    expect(getSpecValue(await updateSpecPrograms({ context: bareContext })).packages).toEqual(foreseen.packages);
  });
});

describe('bell update -g of a package with a security advisory', () =>
{
  it.each([
    { title: 'that is young itself', yank: null },
    { title: 'that is young itself and was yanked since', yank: SPEC_YANK },
  ])('moves off an affected version $title to its young fix, and names the fix', async ({ yank }) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile], versionFields: SPEC_YOUNG_FIELDS });
    const advisory = buildSpecVersionAdvisory();

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http', allowYoung: true }));
    published.republish({
      files: [httpFile, newHttpFile],
      programs: [httpFile.program],
      versionFields: { ...SPEC_YOUNG_FIELDS, advisories: [advisory], yank: yank },
      otherVersions: [{
        version: '1.3.0',
        publishedAt: '2025-12-31T22:00:00.000Z',
        platform: buildSpecProgramPlatform([newHttpFile]),
      }],
    });

    expect(await updateOnly(published.context)).toMatchObject({
      outcome: 'updated',
      previousVersion: '1.2.0',
      version: '1.3.0',
      youngFixes: [{ name: 'acme__http', version: '1.3.0', ageMs: 7_200_000, closedAdvisories: [advisory] }],
      waitingFixes: [],
    });
    expect(listSpecNoticeTexts(published.reportedEvents)).toEqual([
      'Skips the minimum release age: @acme/http 1.3.0, published 2 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes the folder it is joined to.',
    ]);
  });

  it.each([false, true])('names a fix that waits though it moves nothing, --dry-run %s', async (dryRun) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile] });

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(buildSpecWaitingFixContent(httpFile));

    const result = getSpecValue(await updateSpecPrograms({ context: published.context, dryRun: dryRun }));

    expect(result.packages).toMatchObject([
      { outcome: 'unchanged', version: '1.2.0', youngFixes: [], waitingFixes: [specWaitingFix] },
    ]);
    expect(listSpecNoticeTexts(published.reportedEvents)).toEqual([
      `Waits for the minimum release age: ${SPEC_WAITING_FIX_LINE}`,
    ]);
  });

  it('asks with the fix that waits where it moves to another affected version', async () =>
  {
    const olderFile = buildSpecVersionFile('http', '1.1.0');
    const olderVersion = { version: '1.1.0', platform: buildSpecProgramPlatform([olderFile]) };
    const content = buildSpecWaitingFixContent(httpFile);
    const published = await setUpSpecPublishedPackage({
      ...content,
      files: [httpFile, olderFile],
      programs: [httpFile.program],
      otherVersions: [olderVersion, ...(content.otherVersions ?? [])],
    });
    const person = buildSpecPerson('y');

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http@1.1.0' }));

    const update = await updateOnly({ ...published.context, askPerson: person.askPerson }, { yes: false });

    expect(update).toMatchObject({ outcome: 'updated', version: '1.2.0', waitingFixes: [specWaitingFix] });
    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toContain('Waiting fix     @acme/http 1.3.0 closes RATTLEBELL-2026-0001 (high).');
  });
});

describe('a new command name beside a broken record', () =>
{
  it('fails the package that needs it, since the record may hold the name', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);

    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    published.republish(secondContent);

    const recordPath = await breakSpecRecord(published, 'acme__other');
    const { packages } = getSpecValue(
      await updateSpecPrograms({ context: published.context, names: ['@acme/http'] }),
    );

    expect(packages).toMatchObject([{
      outcome: 'failed',
      name: 'acme__http',
      error: { message: expect.stringContaining(recordPath) as string },
    }]);
    expect(await runSpecShell(published.context, 'http; migrate')).toBe('http 1.2.0\nmigrate 1.2.0');
  });
});
