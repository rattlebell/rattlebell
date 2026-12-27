import type { CommandPlace } from './command-links.ts';

import { chmod, lstat, mkdir, readdir, readFile, readlink, symlink, unlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, relative } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { programNameSchema } from '@rattlebell/contract/names';

import { getSpecError } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  createCommandLink,
  deleteOwnCommandLink,
  findCommandPath,
  isCommandFolderOnPath,
  loadCommandPlaceState,
  moveOwnCommandLink,
} from './command-links.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from './program-store.ts';

const SERVE_NAME = programNameSchema.parse('serve');

let testFolderPath = '';
let commandFolderPath = '';
let place: CommandPlace;

beforeEach(async () =>
{
  testFolderPath = await createTemporaryFolder();
  commandFolderPath = join(testFolderPath, 'bin');
  place = {
    programs: createProgramStore(join(testFolderPath, PROGRAMS_FOLDER_NAME)),
    name: SERVE_NAME,
    linkPath: join(commandFolderPath, SERVE_NAME),
  };
});

// The path of a program in the store; no file stands there.
const buildStorePath = (hexDigit: string, name = 'serve'): string =>
{
  return join(testFolderPath, PROGRAMS_FOLDER_NAME, hexDigit.repeat(64), name);
};

const createExecutable = async (path: string): Promise<void> =>
{
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '#!/bin/sh\n');
  await chmod(path, 0o755);
};

// What a person may have put in the place of an own link.
const foreignEntries = [
  { title: 'a file', createEntry: (path: string) => writeFile(path, 'of the person') },
  { title: 'a folder', createEntry: (path: string) => mkdir(path) },
  { title: 'a link elsewhere', createEntry: (path: string) => symlink('/usr/bin/env', path) },
  {
    title: 'a link to another program of the store',
    createEntry: (path: string) => symlink(buildStorePath('a', 'other'), path),
  },
  {
    title: 'a relative link into the store',
    createEntry: (path: string) => symlink(relative(dirname(path), buildStorePath('a')), path),
  },
];

describe('loadCommandPlaceState', () =>
{
  it('answers free where nothing stands, also without the command folder', async () =>
  {
    expect(await loadCommandPlaceState(place)).toEqual({ success: true, value: { kind: 'free' } });

    await mkdir(commandFolderPath);

    expect(await loadCommandPlaceState(place)).toEqual({ success: true, value: { kind: 'free' } });
  });

  it('knows an own link with its target, also one that dangles because the store is empty', async () =>
  {
    await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    const ownLink = { success: true, value: { kind: 'own-link', targetPath: buildStorePath('a') } };

    expect(await loadCommandPlaceState(place)).toEqual(ownLink);

    await createExecutable(buildStorePath('a'));

    expect(await loadCommandPlaceState(place)).toEqual(ownLink);
  });

  it.each(foreignEntries)('answers taken for $title', async ({ createEntry }) =>
  {
    await mkdir(commandFolderPath);
    await createEntry(place.linkPath);

    expect(await loadCommandPlaceState(place)).toEqual({ success: true, value: { kind: 'taken' } });
  });
});

describe('createCommandLink', () =>
{
  it('creates the link with the missing command folder', async () =>
  {
    const created = await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(created).toEqual({ success: true, value: 'created' });
    expect(await readlink(place.linkPath)).toBe(buildStorePath('a'));
  });

  it.each([
    ...foreignEntries,
    { title: 'a dangling own link', createEntry: (path: string) => symlink(buildStorePath('b'), path) },
  ])('answers taken for $title that came since the look, and leaves it', async ({ createEntry }) =>
  {
    await mkdir(commandFolderPath);
    expect(await loadCommandPlaceState(place)).toEqual({ success: true, value: { kind: 'free' } });
    await createEntry(place.linkPath);

    const inodeBefore = (await lstat(place.linkPath)).ino;
    const created = await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(created).toEqual({ success: true, value: 'taken' });
    expect((await lstat(place.linkPath)).ino).toBe(inodeBefore);
  });

  it('lets one of two creates at once win', async () =>
  {
    const created = await Promise.all([
      createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') }),
      createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('b') }),
    ]);

    expect(created.map((result) => result.success ? result.value : null).toSorted()).toEqual(['created', 'taken']);
  });

  it('answers the error of the file system where a file stands in the place of the command folder', async () =>
  {
    await writeFile(commandFolderPath, '');

    const created = await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(getSpecError(created).message).toContain(`could not create the folder ${commandFolderPath}`);
  });
});

describe('moveOwnCommandLink', () =>
{
  it('leads an own link that dangles to another file, and leaves nothing beside it', async () =>
  {
    await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(await moveOwnCommandLink(place, buildStorePath('b'))).toEqual({ success: true, value: 'moved' });
    expect(await readlink(place.linkPath)).toBe(buildStorePath('b'));
    expect(await readdir(commandFolderPath)).toEqual(['serve']);
  });

  it('creates no link where none stands', async () =>
  {
    await mkdir(commandFolderPath);

    expect(await moveOwnCommandLink(place, buildStorePath('b'))).toEqual({ success: true, value: 'free' });
    expect(await readdir(commandFolderPath)).toEqual([]);
  });

  it.each(foreignEntries)('leaves $title in the place of the own link', async ({ createEntry }) =>
  {
    await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });
    await unlink(place.linkPath);
    await createEntry(place.linkPath);

    const inodeBefore = (await lstat(place.linkPath)).ino;

    expect(await moveOwnCommandLink(place, buildStorePath('b'))).toEqual({ success: true, value: 'taken' });
    expect((await lstat(place.linkPath)).ino).toBe(inodeBefore);
    expect(await readdir(commandFolderPath)).toEqual(['serve']);
  });
});

describe('deleteOwnCommandLink', () =>
{
  it('deletes the link and keeps the program, then finds none', async () =>
  {
    await createExecutable(buildStorePath('a'));
    await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(await deleteOwnCommandLink(place)).toEqual({ success: true, value: 'deleted' });
    expect(await readdir(commandFolderPath)).toEqual([]);
    expect(await readFile(buildStorePath('a'), 'utf8')).toBe('#!/bin/sh\n');
    expect(await deleteOwnCommandLink(place)).toEqual({ success: true, value: 'free' });
  });

  it('deletes an own link that dangles', async () =>
  {
    await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(await deleteOwnCommandLink(place)).toEqual({ success: true, value: 'deleted' });
    expect(await readdir(commandFolderPath)).toEqual([]);
  });

  it.each(foreignEntries)('leaves $title', async ({ createEntry }) =>
  {
    await mkdir(commandFolderPath);
    await createEntry(place.linkPath);

    expect(await deleteOwnCommandLink(place)).toEqual({ success: true, value: 'taken' });
    expect(await readdir(commandFolderPath)).toEqual(['serve']);
  });
});

describe('findCommandPath', () =>
{
  const findServe = (entries: string[]): Promise<string | null> =>
  {
    return findCommandPath({
      name: SERVE_NAME,
      pathVariable: entries.join(delimiter),
      currentFolderPath: join(testFolderPath, 'current'),
    });
  };

  it('answers the first file with the right to execute, past every entry a shell passes over', async () =>
  {
    const folderPaths = ['with-folder', 'with-text', 'with-dangling-link', 'first', 'second'].map((name) =>
    {
      return join(testFolderPath, name);
    });
    const [withFolder = '', withText = '', withDanglingLink = '', first = '', second = ''] = folderPaths;

    await mkdir(join(withFolder, 'serve'), { recursive: true });
    await mkdir(withText);
    await writeFile(join(withText, 'serve'), 'no command', { mode: 0o644 });
    await mkdir(withDanglingLink);
    await symlink(buildStorePath('a'), join(withDanglingLink, 'serve'));
    await createExecutable(join(first, 'serve'));
    await createExecutable(join(second, 'serve'));

    expect(await findServe([join(testFolderPath, 'missing'), join(withText, 'serve'), ...folderPaths])).toBe(
      join(first, 'serve'),
    );
  });

  it('answers the path of a link that leads to a command', async () =>
  {
    await createExecutable(buildStorePath('a'));
    await createCommandLink({ linkPath: place.linkPath, targetPath: buildStorePath('a') });

    expect(await findServe([commandFolderPath])).toBe(place.linkPath);
  });

  it('answers null where no folder holds the command', async () =>
  {
    await createExecutable(join(testFolderPath, 'current', 'serve'));
    await createExecutable(join(commandFolderPath, 'other'));

    expect(await findServe([commandFolderPath])).toBeNull();
  });

  it.each([
    { title: 'an empty entry', entry: '', commandPath: 'current/serve' },
    { title: 'a dot', entry: '.', commandPath: 'current/serve' },
    { title: 'a relative entry', entry: 'tools', commandPath: 'current/tools/serve' },
  ])('looks from the current folder for $title', async (testCase) =>
  {
    const commandPath = join(testFolderPath, testCase.commandPath);

    await createExecutable(commandPath);

    expect(await findServe(['/nowhere', testCase.entry])).toBe(commandPath);
  });
});

describe('isCommandFolderOnPath', () =>
{
  it.each([
    { pathVariable: '/usr/bin:/home/user/.local/bin', isOnPath: true },
    { pathVariable: '/home/user/.local/bin/:/usr/bin', isOnPath: true },
    { pathVariable: '/usr/bin:/home/user/.local/bin/tools', isOnPath: false },
    { pathVariable: '', isOnPath: false },
  ])('answers $isOnPath for the PATH "$pathVariable"', ({ pathVariable, isOnPath }) =>
  {
    expect(isCommandFolderOnPath('/home/user/.local/bin', pathVariable)).toBe(isOnPath);
  });

  it('counts no entry that depends on the current folder', () =>
  {
    expect(isCommandFolderOnPath(process.cwd(), '.')).toBe(false);
    expect(isCommandFolderOnPath(process.cwd(), '')).toBe(false);
  });
});
