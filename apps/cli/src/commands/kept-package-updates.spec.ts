import { rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';
import type { CommandChange } from './keep-programs.ts';
import type { OutdatedGlobalResult } from './outdated-global.ts';
import type { UpdateGlobalResult } from './update-global.ts';

import { buildSpecProgramCheck, buildSpecWithheldProgram } from '@rattlebell/contract/package-document.fixtures';
import { openRegistryAccess } from '../lib/registry-access.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { loadFolderSnapshot } from '../testing/folder-snapshot.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecProgramPlatform,
  buildSpecVersionFile,
  getSpecCommandPath,
  stopAfterSpecRecord,
  updateSpecPrograms,
} from '../testing/kept-programs.ts';
import { answerSpecPackage, listSpecFileRequests, setUpSpecPublishedPackage } from '../testing/published-programs.ts';
import { outdatedGlobalCommand } from './outdated-global.ts';

const httpFile = buildSpecVersionFile('http', '1.2.0');
const migrateFile = buildSpecVersionFile('migrate', '1.2.0');
const newHttpFile = buildSpecVersionFile('http', '1.3.0');
const newServeFile = buildSpecVersionFile('serve', '1.3.0');
const candidateFile = buildSpecVersionFile('http', '2.0.0-rc.1');
const releaseFile = buildSpecVersionFile('http', '2.0.0');
const ioFile = buildSpecVersionFile('io', '1.0.0');
const newIoFile = buildSpecVersionFile('io', '1.1.0');
const newMigrateFile = buildSpecVersionFile('migrate', '1.1.0');

type SpecContent = Parameters<SpecPublishedPackage['republish']>[0];

// 1.2.0 with http and migrate, then 1.3.0 beside it with http and serve.
const firstContent: SpecContent = { files: [httpFile, migrateFile] };
const secondContent: SpecContent = {
  files: [newHttpFile, newServeFile],
  programs: [httpFile.program, migrateFile.program],
  otherVersions: [{ version: '1.3.0', platform: buildSpecProgramPlatform([newHttpFile, newServeFile]) }],
};

const candidateVersion = { version: '2.0.0-rc.1', platform: buildSpecProgramPlatform([candidateFile]) };
const candidateContent: SpecContent = {
  files: [httpFile, candidateFile],
  programs: [httpFile.program],
  otherVersions: [candidateVersion],
};

const oldIo = { version: '1.0.0', platform: buildSpecProgramPlatform([ioFile]) };
const newIo = { version: '1.1.0', platform: buildSpecProgramPlatform([newIoFile, newMigrateFile]) };

const ioRange = { acme__io: '^1.0.0' };
const oldSet = { dependencies: { acme__io: '1.0.0' }, programs: [httpFile.program] };
const combinedFile = buildSpecVersionFile('http', '1.2.0-with-io-1.1.0');

const buildCombinedContent = (newProgram: typeof combinedFile): SpecContent =>
{
  const newSet = { dependencies: { acme__io: '1.1.0' }, programs: [newProgram.program] };

  return {
    files: [httpFile, combinedFile],
    versionFields: { dependencies: ioRange, platform: [buildSpecProgramCheck([oldSet, newSet])] },
    answers: answerSpecPackage('acme__io', [{ version: '1.0.0' }, { version: '1.1.0' }]),
  };
};

const uncombinedContent: SpecContent = {
  files: [httpFile],
  versionFields: { dependencies: ioRange, platform: [buildSpecProgramCheck([oldSet])] },
  answers: answerSpecPackage('acme__io', [{ version: '1.0.0' }]),
};

type SpecCase = {
  title: string;
  content: SpecContent;
  added?: { argument: string; bin?: string; }[];
  // What happens between the add and the update.
  change: (published: SpecPublishedPackage) => void | Promise<void>;
  // The context of the calls after it; the one of the add when left out.
  toContext?: (context: CommandContext) => CommandContext;
  // Of each package: the outcome, and how each command changes.
  expected: { outcome: string; changes?: Record<string, CommandChange>; }[];
};

const cases: SpecCase[] = [
  {
    title: 'a new version, which brings a program and drops another',
    content: firstContent,
    change: (published) => published.republish(secondContent),
    expected: [{ outcome: 'updated', changes: { http: 'updated', serve: 'added' } }],
  },
  {
    title: 'a package with nothing new',
    content: firstContent,
    change: () => undefined,
    expected: [{ outcome: 'unchanged', changes: { http: 'unchanged', migrate: 'unchanged' } }],
  },
  {
    title: 'a package kept with one named program',
    content: firstContent,
    added: [{ argument: '@acme/http', bin: 'http' }],
    change: (published) => published.republish(secondContent),
    expected: [{ outcome: 'updated', changes: { http: 'updated' } }],
  },
  {
    title: 'a new version without any of the named programs',
    content: firstContent,
    added: [{ argument: '@acme/http', bin: 'migrate' }],
    change: (published) => published.republish(secondContent),
    expected: [{ outcome: 'failed' }],
  },
  {
    title: 'the same version with a new file for newer dependencies',
    content: uncombinedContent,
    change: (published) => published.republish(buildCombinedContent(combinedFile)),
    expected: [{ outcome: 'updated', changes: { http: 'updated' } }],
  },
  {
    title: 'the same version with the same file for newer dependencies',
    content: uncombinedContent,
    change: (published) => published.republish(buildCombinedContent(httpFile)),
    expected: [{ outcome: 'updated', changes: { http: 'unchanged' } }],
  },
  {
    title: 'a program store somebody deleted',
    content: firstContent,
    change: (published) => rm(published.programsFolderPath, { recursive: true }),
    expected: [{ outcome: 'updated', changes: { http: 'restored', migrate: 'restored' } }],
  },
  {
    title: 'a link somebody deleted',
    content: firstContent,
    change: (published) => rm(getSpecCommandPath(published.context, 'http')),
    expected: [{ outcome: 'updated', changes: { http: 'restored', migrate: 'unchanged' } }],
  },
  {
    title: 'an update that was stopped before it moved the links',
    content: firstContent,
    change: async (published) =>
    {
      published.republish(secondContent);
      await updateSpecPrograms({ context: stopAfterSpecRecord(published.context) });
    },
    expected: [{ outcome: 'updated', changes: { http: 'restored', serve: 'restored' } }],
  },
  {
    title: 'a prerelease beside an older release',
    content: candidateContent,
    added: [{ argument: '@acme/http@2.0.0-rc.1' }],
    change: () => undefined,
    expected: [{ outcome: 'unchanged', changes: { http: 'unchanged' } }],
  },
  {
    title: 'a prerelease whose release is out',
    content: candidateContent,
    added: [{ argument: '@acme/http@2.0.0-rc.1' }],
    change: (published) =>
    {
      published.republish({
        ...candidateContent,
        files: [httpFile, releaseFile],
        otherVersions: [candidateVersion, { version: '2.0.0', platform: buildSpecProgramPlatform([releaseFile]) }],
      });
    },
    expected: [{ outcome: 'updated', changes: { http: 'updated' } }],
  },
  {
    title: 'a yanked prerelease, which gives way to an older release',
    content: candidateContent,
    added: [{ argument: '@acme/http@2.0.0-rc.1' }],
    change: (published) =>
    {
      published.republish({
        files: [httpFile],
        otherVersions: [{ ...candidateVersion, yank: { yankedAt: '2025-12-31T00:00:00.000Z', message: 'It leaks.' } }],
      });
    },
    expected: [{ outcome: 'updated', changes: { http: 'updated' } }],
  },
  {
    title: 'a release beside a newer prerelease',
    content: candidateContent,
    change: () => undefined,
    expected: [{ outcome: 'unchanged', changes: { http: 'unchanged' } }],
  },
  {
    title: 'a new program whose name is taken',
    content: firstContent,
    change: async (published) =>
    {
      published.republish(secondContent);
      await writeFile(getSpecCommandPath(published.context, 'serve'), 'of the person');
    },
    expected: [{ outcome: 'failed' }],
  },
  {
    title: 'a lost program whose place somebody took',
    content: firstContent,
    change: async (published) =>
    {
      const migratePath = getSpecCommandPath(published.context, 'migrate');

      published.republish(secondContent);
      await rm(migratePath);
      await writeFile(migratePath, 'of the person');
    },
    expected: [{ outcome: 'updated', changes: { http: 'updated', serve: 'added' } }],
  },
  {
    title: 'a program the registry took back',
    content: { files: [httpFile] },
    change: (published) =>
    {
      published.republish({
        files: [],
        programs: [buildSpecWithheldProgram({ name: 'http', cause: { kind: 'blocked', message: 'It mines coins.' } })],
      });
    },
    expected: [{ outcome: 'failed' }],
  },
  {
    title: 'a changed file in the place of the new one',
    content: firstContent,
    change: async (published) =>
    {
      published.republish(secondContent);
      await updateSpecPrograms({ context: published.context });

      const newPath = `${published.programsFolderPath}/${integrityToHexDigest(newHttpFile.integrity)}/http`;

      published.republish({ ...secondContent, otherVersions: [] });
      await addSpecPrograms({ context: published.context, argument: '@acme/http@1.2.0' });
      await rm(newPath);
      await writeFile(newPath, 'changed');
      published.republish(secondContent);
    },
    expected: [{ outcome: 'failed' }],
  },
  {
    title: 'a package of another registry',
    content: firstContent,
    change: () => undefined,
    toContext: (context) => ({ ...context, registryUrl: DEFAULT_REGISTRY_URL }),
    expected: [{ outcome: 'failed' }],
  },
  {
    title: 'a broken record beside a whole one',
    content: {
      files: [httpFile, ioFile],
      programs: [httpFile.program],
      answers: answerSpecPackage('acme__io', [oldIo]),
    },
    added: [{ argument: '@acme/http' }, { argument: '@acme/io' }],
    change: async (published) =>
    {
      await breakSpecRecord(published, 'acme__http');
    },
    expected: [{ outcome: 'failed' }, { outcome: 'unchanged', changes: { io: 'unchanged' } }],
  },
  {
    title: 'a name one package gives away and the next one takes, also found through the PATH',
    content: {
      files: [httpFile, migrateFile, ioFile],
      programs: [httpFile.program, migrateFile.program],
      answers: answerSpecPackage('acme__io', [oldIo]),
    },
    added: [{ argument: '@acme/http' }, { argument: '@acme/io' }],
    change: (published) =>
    {
      published.republish({
        ...secondContent,
        files: [newHttpFile, newServeFile, newIoFile, newMigrateFile],
        answers: answerSpecPackage('acme__io', [oldIo, newIo]),
      });
    },
    toContext: (context) => ({ ...context, env: { ...context.env, PATH: context.commandFolderPath } }),
    expected: [
      { outcome: 'updated', changes: { http: 'updated', serve: 'added' } },
      { outcome: 'updated', changes: { io: 'updated', migrate: 'added' } },
    ],
  },
  {
    title: 'a name both packages want anew, which the first one gets',
    content: {
      files: [httpFile, ioFile],
      programs: [httpFile.program],
      answers: answerSpecPackage('acme__io', [oldIo]),
    },
    added: [{ argument: '@acme/http' }, { argument: '@acme/io' }],
    change: (published) =>
    {
      const newFiles = [newHttpFile, newMigrateFile];

      published.republish({
        files: [...newFiles, newIoFile],
        programs: [httpFile.program],
        otherVersions: [{ version: '1.3.0', platform: buildSpecProgramPlatform(newFiles) }],
        answers: answerSpecPackage('acme__io', [oldIo, newIo]),
      });
    },
    expected: [{ outcome: 'updated', changes: { http: 'updated', migrate: 'added' } }, { outcome: 'failed' }],
  },
];

const refuseQuestion = (): never =>
{
  throw new Error('A plan asks nobody.');
};

const loadOutdated = async (context: CommandContext): Promise<OutdatedGlobalResult> =>
{
  return getSpecValue(
    await outdatedGlobalCommand.run({ options: { global: true, compiler: null }, positionals: [] }, context),
  );
};

type SpecUpdate = UpdateGlobalResult['packages'][number];

// An entry without what a plan alone says.
const toActualUpdate = (update: SpecUpdate): unknown =>
{
  if (update.outcome === 'failed')
  {
    return update;
  }

  const commands = update.commands.map(({ name, path, origin, integrity }) => ({ name, path, origin, integrity }));

  return update.outcome === 'updated'
    ? {
      outcome: update.outcome,
      name: update.name,
      previousVersion: update.previousVersion,
      version: update.version,
      youngFixes: update.youngFixes,
      waitingFixes: update.waitingFixes,
      commands: commands,
      removedCommands: update.removedCommands,
    }
    : {
      outcome: update.outcome,
      name: update.name,
      version: update.version,
      youngFixes: update.youngFixes,
      waitingFixes: update.waitingFixes,
      commands: commands,
    };
};

const listChanges = (update: SpecUpdate): Record<string, unknown> | undefined =>
{
  return update.outcome === 'failed'
    ? undefined
    : Object.fromEntries(update.commands.map((command) => [command.name, 'change' in command ? command.change : null]));
};

describe('the plan of the updates of kept packages', () =>
{
  it('leaves the recorded document alone online and reads it offline', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const home = dirname(published.programsFolderPath);
    const open = (isOffline: boolean): CommandContext =>
    {
      return {
        ...published.context,
        ...openRegistryAccess({ ...published.context, storeFolderPath: join(home, 'store'), isOffline: isOffline }),
      };
    };
    const online = open(false);

    getSpecValue(await addSpecPrograms({ context: online, argument: '@acme/http' }));
    published.republish(secondContent);
    const snapshot = await loadFolderSnapshot(home);

    expect(await loadOutdated(online)).toMatchObject({ packages: [{ updateVersion: '1.3.0' }] });
    expect(getSpecValue(await updateSpecPrograms({ context: online, dryRun: true }))).toMatchObject({
      packages: [{ outcome: 'updated' }],
    });
    expect(await loadFolderSnapshot(home)).toEqual(snapshot);

    const count = published.registry.requests.length;
    const offline = open(true);

    expect(await loadOutdated(offline)).toEqual({ checkedPackageCount: 1, packages: [] });
    expect(getSpecValue(await updateSpecPrograms({ context: offline, dryRun: true }))).toMatchObject({
      packages: [{ outcome: 'unchanged', version: '1.2.0' }],
    });
    expect(published.registry.requests).toHaveLength(count);
    expect(await loadFolderSnapshot(home)).toEqual(snapshot);
  });

  it.each(cases)('changes nothing and says what the update then does for $title', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage(testCase.content);

    for (const added of testCase.added ?? [{ argument: '@acme/http' }])
    {
      getSpecValue(await addSpecPrograms({ context: published.context, ...added }));
    }

    await testCase.change(published);

    const context = testCase.toContext?.(published.context) ?? published.context;
    const planContext = { ...context, askPerson: refuseQuestion };
    const homeFolderPath = dirname(published.programsFolderPath);
    const snapshot = await loadFolderSnapshot(homeFolderPath);
    const fileRequestCount = listSpecFileRequests(published.registry).length;

    const outdated = await loadOutdated(planContext);
    const foreseen = getSpecValue(await updateSpecPrograms({ context: planContext, dryRun: true, yes: false }));

    expect(await loadFolderSnapshot(homeFolderPath)).toEqual(snapshot);
    expect(listSpecFileRequests(published.registry)).toHaveLength(fileRequestCount);
    expect(foreseen.packages.map((update) => ({ outcome: update.outcome, changes: listChanges(update) }))).toEqual(
      testCase.expected.map((expected) => ({ outcome: expected.outcome, changes: expected.changes })),
    );

    const updated = getSpecValue(await updateSpecPrograms({ context: context }));

    expect(foreseen.packages.map(toActualUpdate)).toEqual(updated.packages);

    // bell outdated -g lists what the update would not leave as it is; no version here is held back.
    const listed = outdated.packages.map((entry) =>
    {
      return entry.kind === 'failed'
        ? { outcome: 'failed', name: entry.name, error: entry.error }
        : { outcome: entry.hasUpdate ? 'updated' : 'unchanged', name: entry.name, version: entry.updateVersion };
    });

    expect(updated.packages.filter((update) => update.outcome !== 'unchanged')).toMatchObject(listed);
    expect(listed).toHaveLength(updated.packages.filter((update) => update.outcome !== 'unchanged').length);
  });

  it('takes no lock, so it answers while another bell changes the kept programs', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const { context } = published;

    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    published.republish(secondContent);

    const answers = await context.keptPrograms.runExclusively(async () =>
    {
      return {
        success: true,
        value: {
          outdated: await loadOutdated(context),
          foreseen: getSpecValue(await updateSpecPrograms({ context: context, dryRun: true })),
          updated: await updateSpecPrograms({ context: context }),
        },
      };
    });

    expect(getSpecValue(answers)).toMatchObject({
      outdated: { packages: [{ name: 'acme__http', hasUpdate: true }] },
      foreseen: { packages: [{ outcome: 'updated' }] },
      updated: { success: false, error: { code: 'kept-programs-busy' } },
    });
  });

  it('creates nothing in a home where nothing is kept', async () =>
  {
    const published = await setUpSpecPublishedPackage(firstContent);
    const homeFolderPath = dirname(published.programsFolderPath);
    const snapshot = await loadFolderSnapshot(homeFolderPath);

    expect(await loadOutdated(published.context)).toEqual({ checkedPackageCount: 0, packages: [] });
    expect(getSpecValue(await updateSpecPrograms({ context: published.context, dryRun: true }))).toEqual({
      isDryRun: true,
      packages: [],
    });
    expect(await loadFolderSnapshot(homeFolderPath)).toEqual(snapshot);
    expect(published.registry.requests).toEqual([]);
  });
});
