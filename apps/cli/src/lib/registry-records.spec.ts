import { chmod, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { SavedAnswer } from './registry-records.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { closeFolderIfCanBePrivate, deleteEntry } from './file-system.ts';
import { loadJsonFile, saveJsonFile } from './json-file.ts';
import { createRegistryRecords, findRegistryAnswer } from './registry-records.ts';

// A full disk and a file nobody may delete, which no spec makes for root.
vi.mock('./json-file.ts', { spy: true });
vi.mock('./file-system.ts', { spy: true });

const NOW = new Date('2026-12-28T12:00:00.000Z');
const EARLIER = new Date('2026-12-20T14:03:00.000Z');
const LATER = new Date('2026-12-27T08:00:00.000Z');
const FUTURE = new Date('2027-03-01T00:00:00.000Z');

const name = packageNameSchema.parse('http');
const scopedName = packageNameSchema.parse('acme__http');
const document = buildSpecAgedPackageDocument({ name: name, now: NOW, versions: [{ version: '1.2.0' }] });
const scopedDocument = buildSpecAgedPackageDocument({ name: scopedName, now: NOW, versions: [{ version: '1.2.0' }] });

const refusedWrite: BellError = { code: 'file-system-failed', message: 'The disk is full.', fix: 'Free some space.' };
const refusedDeletion: BellError = { code: 'file-system-failed', message: 'It stays.', fix: 'Delete it.' };

const buildFound = (loadedAt: Date): SavedAnswer<PackageDocument> =>
{
  return { loadedAt: loadedAt, answer: { success: true, value: document } };
};

const buildNotFound = (loadedAt: Date): SavedAnswer<PackageDocument> =>
{
  return {
    loadedAt: loadedAt,
    answer: {
      success: false,
      error: { code: 'not-found', message: 'There is no such package.', fix: 'Check the name.' },
    },
  };
};

const openSpecRecords = async (registryUrl = SPEC_REGISTRY_URL) =>
{
  const storeFolderPath = await createTemporaryFolder();
  const records = createRegistryRecords({ storeFolderPath: storeFolderPath, registryUrl: registryUrl });
  const folderPath = join(storeFolderPath, '.registry', encodeURIComponent(registryUrl));
  const documentAnswers = records.getPackageDocumentAnswers(name);

  return {
    storeFolderPath: storeFolderPath,
    records: records,
    savedAnswers: {
      load: documentAnswers.load,
      save: (saved: SavedAnswer<PackageDocument>, now: () => Date) =>
      {
        return documentAnswers.save({ ...saved, canBePrivate: false, now: now });
      },
    },
    getFilePath: (loadedAt: Date) => join(folderPath, 'packages', 'http', `${loadedAt.getTime()}.json`),
  };
};

const getNow = (): Date =>
{
  return NOW;
};

describe('createRegistryRecords', () =>
{
  beforeEach(() =>
  {
    vi.mocked(saveJsonFile).mockClear();
    vi.mocked(deleteEntry).mockClear();
  });

  it('answers a document and the list of the toolchains as they were saved', async () =>
  {
    const { savedAnswers, records } = await openSpecRecords();
    const savedList = {
      loadedAt: EARLIER,
      answer: { success: true as const, value: { toolchains: [specListedRelease] } },
    };

    expect(await savedAnswers.save(buildFound(EARLIER), getNow)).toBeNull();
    expect(await records.toolchainListAnswers.save({ ...savedList, canBePrivate: false, now: getNow })).toBeNull();

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildFound(EARLIER));
    expect(getSpecValue(await records.toolchainListAnswers.load())).toEqual(savedList);
  });

  it('answers the not-found of the registry as it was saved', async () =>
  {
    const { savedAnswers } = await openSpecRecords();

    await savedAnswers.save(buildNotFound(EARLIER), getNow);

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(EARLIER));
  });

  it('holds nothing for a package no answer was saved for', async () =>
  {
    const { savedAnswers } = await openSpecRecords();

    expect(getSpecValue(await savedAnswers.load())).toBeNull();
  });

  it.each([
    { title: 'half a file', text: '{"loadedAt":' },
    {
      title: 'a document of another form',
      text: JSON.stringify({ ...buildFound(EARLIER), answer: { success: true, value: {} } }),
    },
    {
      title: 'the document of another package',
      text: JSON.stringify({
        loadedAt: EARLIER,
        answer: { success: true, value: buildSpecAgedPackageDocument({ name: 'strings', now: NOW, versions: [] }) },
      }),
    },
    {
      title: 'an error the registry did not answer about the package',
      text: JSON.stringify({
        loadedAt: EARLIER,
        answer: { success: false, error: { ...refusedWrite, code: 'internal' } },
      }),
    },
  ])('counts $title as not stored, and replaces it', async ({ text }) =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();
    const filePath = getFilePath(EARLIER);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, text);

    expect(getSpecValue(await savedAnswers.load())).toBeNull();
    expect(await savedAnswers.save(buildFound(EARLIER), getNow)).toBeNull();
    expect(getSpecValue(await savedAnswers.load())).toEqual(buildFound(EARLIER));
  });

  it('counts a broken latest record as not stored, although an earlier one stands', async () =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    await writeFile(getFilePath(LATER), '{');

    expect(getSpecValue(await savedAnswers.load())).toBeNull();
  });

  it('passes over a file that is no record', async () =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    await writeFile(`${getFilePath(LATER)}.0b27e62.tmp`, '{');
    await writeFile(join(dirname(getFilePath(LATER)), 'notes.json'), '{');

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildFound(EARLIER));
  });

  it('lists again where a later save deletes the record between the listing and the read', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    vi.mocked(loadJsonFile).mockImplementationOnce(async (params) =>
    {
      await savedAnswers.save(buildNotFound(LATER), getNow);

      return loadJsonFile(params);
    });

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(LATER));
  });

  it('counts a link that leads nowhere as not stored', async () =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    await symlink(join(dirname(getFilePath(LATER)), 'missing'), getFilePath(LATER));

    expect(getSpecValue(await savedAnswers.load())).toBeNull();
  });

  it('answers file-system-failed for a record the system does not read', async () =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();
    const filePath = getFilePath(EARLIER);
    await mkdir(filePath, { recursive: true });

    const error = getSpecError(await savedAnswers.load());

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toContain(filePath);
  });

  it('never replaces a later answer by an earlier one, such as a refusal by the document from before it', async () =>
  {
    const { savedAnswers } = await openSpecRecords();

    await savedAnswers.save(buildNotFound(LATER), getNow);

    expect(await savedAnswers.save(buildFound(EARLIER), getNow)).toBeNull();
    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(LATER));

    await savedAnswers.save(buildFound(NOW), getNow);

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildFound(NOW));
  });

  it('keeps the later answer another run saves in the middle of the write of an earlier one', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    vi.mocked(saveJsonFile).mockImplementationOnce(async (params) =>
    {
      await savedAnswers.save(buildNotFound(LATER), getNow);

      return saveJsonFile(params);
    });

    expect(await savedAnswers.save(buildFound(EARLIER), getNow)).toBeNull();
    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(LATER));
  });

  it('keeps the later answer another run saves in the middle of a write that fails', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    vi.mocked(saveJsonFile).mockImplementationOnce(async () =>
    {
      await savedAnswers.save(buildNotFound(LATER), getNow);

      return { success: false, error: refusedWrite };
    });

    expect(await savedAnswers.save(buildFound(EARLIER), getNow)).toEqual({
      error: refusedWrite,
      isOlderRecordLeft: false,
    });
    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(LATER));
  });

  it('reads the clock after the write, so an answer saved meanwhile is not from the future', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    let clock = EARLIER;
    vi.mocked(saveJsonFile).mockImplementationOnce(async (params) =>
    {
      clock = NOW;
      await savedAnswers.save(buildNotFound(LATER), () => clock);

      return saveJsonFile(params);
    });

    await savedAnswers.save(buildFound(EARLIER), () => clock);

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(LATER));
  });

  it('deletes the earlier records and one from the future of the clock', async () =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();

    await savedAnswers.save(buildFound(EARLIER), getNow);
    await savedAnswers.save(buildNotFound(FUTURE), () => FUTURE);
    await savedAnswers.save(buildFound(LATER), getNow);

    expect(getSpecValue(await savedAnswers.load())).toEqual(buildFound(LATER));
    expect(await readdir(dirname(getFilePath(LATER)))).toEqual([`${LATER.getTime()}.json`]);
  });

  it('is no fault where an earlier record stays beside the new one', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    vi.mocked(deleteEntry).mockResolvedValueOnce({ success: false, error: refusedDeletion });

    expect(await savedAnswers.save(buildNotFound(LATER), getNow)).toBeNull();
    expect(getSpecValue(await savedAnswers.load())).toEqual(buildNotFound(LATER));
  });

  it('tells of a record from the future that stays, which a run offline takes before the new one', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    await savedAnswers.save(buildFound(FUTURE), () => FUTURE);
    vi.mocked(deleteEntry).mockResolvedValueOnce({ success: false, error: refusedDeletion });

    expect(await savedAnswers.save(buildNotFound(LATER), getNow)).toEqual({
      error: refusedDeletion,
      isOlderRecordLeft: true,
    });
  });

  it('deletes the older record where the write fails', async () =>
  {
    const { savedAnswers, getFilePath } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    vi.mocked(saveJsonFile).mockResolvedValueOnce({ success: false, error: refusedWrite });

    expect(await savedAnswers.save(buildFound(LATER), getNow)).toEqual({
      error: refusedWrite,
      isOlderRecordLeft: false,
    });
    expect(getSpecValue(await savedAnswers.load())).toBeNull();
    await expect(readFile(getFilePath(EARLIER))).rejects.toThrow('ENOENT');
  });

  it('tells that the older record is left where it could not be deleted either', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    await savedAnswers.save(buildFound(EARLIER), getNow);
    vi.mocked(saveJsonFile).mockResolvedValueOnce({ success: false, error: refusedWrite });
    vi.mocked(deleteEntry).mockResolvedValueOnce({ success: false, error: refusedDeletion });

    expect(await savedAnswers.save(buildFound(LATER), getNow)).toEqual({
      error: refusedWrite,
      isOlderRecordLeft: true,
    });
    expect(getSpecValue(await savedAnswers.load())).toEqual(buildFound(EARLIER));
  });

  it('tells of no older record where the write fails and none stood', async () =>
  {
    const { savedAnswers } = await openSpecRecords();
    vi.mocked(saveJsonFile).mockResolvedValueOnce({ success: false, error: refusedWrite });

    expect(await savedAnswers.save(buildFound(LATER), getNow)).toEqual({
      error: refusedWrite,
      isOlderRecordLeft: false,
    });
  });

  it('keeps the answers of two registries apart', async () =>
  {
    const { savedAnswers, storeFolderPath } = await openSpecRecords('http://localhost:3000');
    const others = createRegistryRecords({ storeFolderPath: storeFolderPath, registryUrl: 'http://localhost:4000' });

    await savedAnswers.save(buildFound(EARLIER), getNow);

    expect(getSpecValue(await others.getPackageDocumentAnswers(name).load())).toBeNull();
  });
});

describe('the document of a scoped name', () =>
{
  const openScopedRecords = async () =>
  {
    const { storeFolderPath, records } = await openSpecRecords();
    const savedAnswers = records.getPackageDocumentAnswers(scopedName);

    await chmod(storeFolderPath, 0o755);

    return {
      storeFolderPath: storeFolderPath,
      load: savedAnswers.load,
      save: (saved: SavedAnswer<PackageDocument>, canBePrivate = true) =>
      {
        return savedAnswers.save({ ...saved, canBePrivate: canBePrivate, now: getNow });
      },
    };
  };

  const buildScopedFound = (loadedAt: Date): SavedAnswer<PackageDocument> =>
  {
    return { loadedAt: loadedAt, answer: { success: true, value: scopedDocument } };
  };

  it('stays where the registry answers not-found later, which a missing right gives too', async () =>
  {
    const { save, load } = await openScopedRecords();
    await save(buildScopedFound(EARLIER));

    expect(await save(buildNotFound(LATER))).toBeNull();
    expect(getSpecValue(await load())).toEqual(buildScopedFound(EARLIER));
  });

  it('gives way to a later document, also after a not-found nothing stood for', async () =>
  {
    const { save, load } = await openScopedRecords();

    await save(buildNotFound(EARLIER));

    expect(getSpecValue(await load())).toEqual(buildNotFound(EARLIER));

    await save(buildNotFound(LATER));

    expect(getSpecValue(await load())).toEqual(buildNotFound(LATER));

    await save(buildScopedFound(NOW));

    expect(getSpecValue(await load())).toEqual(buildScopedFound(NOW));
  });

  it('answers the fault of a record nobody can read, and deletes nothing', async () =>
  {
    const { save } = await openScopedRecords();
    await save(buildScopedFound(EARLIER));
    vi.mocked(deleteEntry).mockClear();
    vi.mocked(loadJsonFile).mockResolvedValueOnce({ kind: 'unreadable', systemCode: 'EACCES' });

    expect(await save(buildNotFound(LATER))).toMatchObject({
      error: { code: 'file-system-failed' },
      isOlderRecordLeft: false,
    });
    expect(deleteEntry).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('closes the store for a document alone that may be private', async () =>
  {
    const { storeFolderPath, save } = await openScopedRecords();

    await save(buildNotFound(EARLIER));
    await save(buildScopedFound(LATER), false);

    expect(await loadPermissionBits(storeFolderPath)).toBe(0o755);

    await save(buildScopedFound(NOW));

    expect(await loadPermissionBits(storeFolderPath)).toBe(0o700);
  });

  it('is no answer of a run offline where the store does not close', async () =>
  {
    const { save, load } = await openScopedRecords();
    vi.mocked(closeFolderIfCanBePrivate).mockResolvedValueOnce({ success: false, error: refusedWrite });

    expect(await save(buildScopedFound(LATER))).toEqual({ error: refusedWrite, isOlderRecordLeft: false });
    expect(getSpecValue(await load())).toBeNull();
  });
});

describe('findRegistryAnswer', () =>
{
  it('answers a success and a not-found, and null for a failure that says nothing about the thing', () =>
  {
    const found = buildFound(EARLIER).answer;
    const notFound = buildNotFound(EARLIER).answer;

    expect(findRegistryAnswer(found)).toEqual(found);
    expect(findRegistryAnswer(notFound)).toEqual(notFound);
    expect(findRegistryAnswer({ success: false, error: refusedWrite })).toBeNull();
  });
});
