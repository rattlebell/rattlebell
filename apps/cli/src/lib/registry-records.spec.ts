import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { deleteEntry } from './file-system.ts';
import { saveJsonFile } from './json-file.ts';
import { createRegistryRecords } from './registry-records.ts';

// A full disk and a file nobody may delete, which no spec makes for root.
vi.mock('./json-file.ts', { spy: true });
vi.mock('./file-system.ts', { spy: true });

const NOW = new Date('2026-12-28T12:00:00.000Z');
const EARLIER = new Date('2026-12-20T14:03:00.000Z');
const LATER = new Date('2026-12-27T08:00:00.000Z');
const FUTURE = new Date('2027-03-01T00:00:00.000Z');

const name = packageNameSchema.parse('acme__http');
const document = buildSpecAgedPackageDocument({ name: name, now: NOW, versions: [{ version: '1.2.0' }] });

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

  return {
    storeFolderPath: storeFolderPath,
    records: records,
    file: records.getPackageDocumentFile(name),
    filePath: join(folderPath, 'packages', 'acme__http.json'),
  };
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
    const { file, records } = await openSpecRecords();
    const savedList = {
      loadedAt: EARLIER,
      answer: { success: true as const, value: { toolchains: [specListedRelease] } },
    };

    expect(await file.save(buildFound(EARLIER), NOW)).toBeNull();
    expect(await records.toolchainListFile.save(savedList, NOW)).toBeNull();

    expect(getSpecValue(await file.load())).toEqual(buildFound(EARLIER));
    expect(getSpecValue(await records.toolchainListFile.load())).toEqual(savedList);
  });

  it('answers the not-found of the registry as it was saved', async () =>
  {
    const { file } = await openSpecRecords();

    await file.save(buildNotFound(EARLIER), NOW);

    expect(getSpecValue(await file.load())).toEqual(buildNotFound(EARLIER));
  });

  it('holds nothing for a package no answer was saved for', async () =>
  {
    const { file } = await openSpecRecords();

    expect(getSpecValue(await file.load())).toBeNull();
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
    const { file, filePath } = await openSpecRecords();
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, text);

    expect(getSpecValue(await file.load())).toBeNull();
    expect(await file.save(buildFound(EARLIER), NOW)).toBeNull();
    expect(getSpecValue(await file.load())).toEqual(buildFound(EARLIER));
  });

  it('answers file-system-failed for a record the system does not read', async () =>
  {
    const { file, filePath } = await openSpecRecords();
    await mkdir(filePath, { recursive: true });

    const error = getSpecError(await file.load());

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toContain(filePath);
  });

  it('never replaces a later answer by an earlier one, such as a refusal by the document from before it', async () =>
  {
    const { file } = await openSpecRecords();

    await file.save(buildNotFound(LATER), NOW);

    expect(await file.save(buildFound(EARLIER), NOW)).toBeNull();
    expect(getSpecValue(await file.load())).toEqual(buildNotFound(LATER));

    await file.save(buildFound(NOW), NOW);

    expect(getSpecValue(await file.load())).toEqual(buildFound(NOW));
  });

  it('replaces a record from the future of the clock', async () =>
  {
    const { file } = await openSpecRecords();

    await file.save(buildNotFound(FUTURE), FUTURE);
    await file.save(buildFound(LATER), NOW);

    expect(getSpecValue(await file.load())).toEqual(buildFound(LATER));
  });

  it('deletes the older record a failed save could not replace', async () =>
  {
    const { file, filePath } = await openSpecRecords();
    await file.save(buildFound(EARLIER), NOW);
    vi.mocked(saveJsonFile).mockResolvedValueOnce({ success: false, error: refusedWrite });

    expect(await file.save(buildFound(LATER), NOW)).toEqual({ error: refusedWrite, isOlderRecordLeft: false });
    expect(getSpecValue(await file.load())).toBeNull();
    await expect(readFile(filePath)).rejects.toThrow('ENOENT');
  });

  it('tells that the older record is left where it could not be deleted either', async () =>
  {
    const { file } = await openSpecRecords();
    await file.save(buildFound(EARLIER), NOW);
    vi.mocked(saveJsonFile).mockResolvedValueOnce({ success: false, error: refusedWrite });
    vi.mocked(deleteEntry).mockResolvedValueOnce({ success: false, error: refusedDeletion });

    expect(await file.save(buildFound(LATER), NOW)).toEqual({ error: refusedWrite, isOlderRecordLeft: true });
    expect(getSpecValue(await file.load())).toEqual(buildFound(EARLIER));
  });

  it('tells of no older record where none stood and the deletion fails too', async () =>
  {
    const { file } = await openSpecRecords();
    vi.mocked(saveJsonFile).mockResolvedValueOnce({ success: false, error: refusedWrite });
    vi.mocked(deleteEntry).mockResolvedValueOnce({ success: false, error: refusedDeletion });

    expect(await file.save(buildFound(LATER), NOW)).toEqual({ error: refusedWrite, isOlderRecordLeft: false });
  });

  it('keeps the answers of two registries apart', async () =>
  {
    const { file, storeFolderPath } = await openSpecRecords('http://localhost:3000');
    const others = createRegistryRecords({ storeFolderPath: storeFolderPath, registryUrl: 'http://localhost:4000' });

    await file.save(buildFound(EARLIER), NOW);

    expect(getSpecValue(await others.getPackageDocumentFile(name).load())).toBeNull();
  });
});
