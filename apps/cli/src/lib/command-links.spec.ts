import type { CommandPlace } from './command-links.ts';

import { chmod, lstat, mkdir, readdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, relative } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { programNameSchema } from '@rattlebell/contract/names';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import {
  deleteOwnCommandLink,
  findCommandPath,
  isCommandFolderOnPath,
  loadCommandPlaceState,
  placeCommandLink,
} from './command-links.ts';
import { loadLinkTarget } from './file-system.ts';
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
    await placeCommandLink(place, buildStorePath('a'));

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

describe('placeCommandLink', () =>
{
  it('creates the link with the missing command folder', async () =>
  {
    expect(await placeCommandLink(place, buildStorePath('a'))).toEqual({ success: true, value: 'placed' });
    expect(getSpecValue(await loadLinkTarget(place.linkPath))).toBe(buildStorePath('a'));
  });

  it('leads an own link that dangles to another file, and leaves nothing beside it', async () =>
  {
    await placeCommandLink(place, buildStorePath('a'));

    expect(await placeCommandLink(place, buildStorePath('b'))).toEqual({ success: true, value: 'placed' });
    expect(getSpecValue(await loadLinkTarget(place.linkPath))).toBe(buildStorePath('b'));
    expect(await readdir(commandFolderPath)).toEqual(['serve']);
  });

  it('creates the link anew where the own one went', async () =>
  {
    await placeCommandLink(place, buildStorePath('a'));
    await unlink(place.linkPath);

    expect(await placeCommandLink(place, buildStorePath('b'))).toEqual({ success: true, value: 'placed' });
    expect(getSpecValue(await loadLinkTarget(place.linkPath))).toBe(buildStorePath('b'));
  });

  it.each(foreignEntries)('answers taken for $title, and leaves it', async ({ createEntry }) =>
  {
    await mkdir(commandFolderPath);
    await createEntry(place.linkPath);

    const inodeBefore = (await lstat(place.linkPath)).ino;

    expect(await placeCommandLink(place, buildStorePath('a'))).toEqual({ success: true, value: 'taken' });
    expect((await lstat(place.linkPath)).ino).toBe(inodeBefore);
    expect(await readdir(commandFolderPath)).toEqual(['serve']);
  });

  // The slower call finds the place free and then taken, or finds the link of the faster one, which is an own link.
  it('leaves the link of a call that answers placed when two run at once', async () =>
  {
    const placements = await Promise.all([buildStorePath('a'), buildStorePath('b')].map(async (targetPath) =>
    {
      return { targetPath: targetPath, placement: getSpecValue(await placeCommandLink(place, targetPath)) };
    }));

    const linkedPath = getSpecValue(await loadLinkTarget(place.linkPath));

    expect(placements).toContainEqual({ targetPath: linkedPath, placement: 'placed' });
    expect(await readdir(commandFolderPath)).toEqual(['serve']);
  });

  it('answers the error of the file system where a file stands in the place of the command folder', async () =>
  {
    await writeFile(commandFolderPath, '');

    const placed = await placeCommandLink(place, buildStorePath('a'));

    expect(getSpecError(placed).message).toContain(commandFolderPath);
  });
});

describe('deleteOwnCommandLink', () =>
{
  it('deletes the link and keeps the program, then finds none', async () =>
  {
    await createExecutable(buildStorePath('a'));
    await placeCommandLink(place, buildStorePath('a'));

    expect(await deleteOwnCommandLink(place)).toEqual({ success: true, value: 'deleted' });
    expect(await readdir(commandFolderPath)).toEqual([]);
    expect(await readFile(buildStorePath('a'), 'utf8')).toBe('#!/bin/sh\n');
    expect(await deleteOwnCommandLink(place)).toEqual({ success: true, value: 'free' });
  });

  it('deletes an own link that dangles', async () =>
  {
    await placeCommandLink(place, buildStorePath('a'));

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

// A file of Windows has no right to execute, by which the function knows a command.
describe.skipIf(process.platform === 'win32')('findCommandPath', () =>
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
    await placeCommandLink(place, buildStorePath('a'));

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
    { entries: ['/usr/bin', '/home/user/.local/bin'], isOnPath: true },
    { entries: ['/home/user/.local/bin/', '/usr/bin'], isOnPath: true },
    { entries: ['/usr/bin', '/home/user/.local/bin/tools'], isOnPath: false },
    { entries: [], isOnPath: false },
  ])('answers $isOnPath for a PATH of $entries', ({ entries, isOnPath }) =>
  {
    expect(isCommandFolderOnPath('/home/user/.local/bin', entries.join(delimiter))).toBe(isOnPath);
  });

  it('counts no entry that depends on the current folder', () =>
  {
    expect(isCommandFolderOnPath(process.cwd(), '.')).toBe(false);
    expect(isCommandFolderOnPath(process.cwd(), '')).toBe(false);
  });
});
