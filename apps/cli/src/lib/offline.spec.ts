import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { packageNameSchema } from '@rattlebell/contract/names';

import type { LoadDocument } from '../resolve/resolve.ts';

import { getSpecError } from '../testing/bell-result.ts';
import { buildSpecPackageDocumentFromVersions } from '@rattlebell/contract/package-document.fixtures';
import {
  buildNotStoredError,
  collectMissingDocuments,
  findNotStoredError,
  formatDocumentText,
  formatOfflineAge,
  isOfflineChosen,
  nameEachMissingDocument,
} from './offline.ts';

const storedName = packageNameSchema.parse('geometry');
const missingName = packageNameSchema.parse('strings');
const otherMissingName = packageNameSchema.parse('acme__http');

const storedDocument = buildSpecPackageDocumentFromVersions({ name: storedName, versions: [] });

const loadSpecDocument: LoadDocument = (name) =>
{
  return Promise.resolve(
    name === storedName
      ? { success: true, value: storedDocument }
      : { success: false, error: buildNotStoredError([formatDocumentText(name)]) },
  );
};

// Asks for all names side by side and ends with the first error, as the search of a resolution does.
const buildSpecResolution = (names: (typeof storedName)[]) =>
{
  return async (loadDocument: LoadDocument): Promise<BellResult<PackageDocument[]>> =>
  {
    const documents = await Promise.all(names.map(loadDocument));
    const failed = documents.find((document) => !document.success);

    return failed
      ?? { success: true, value: documents.flatMap((document) => document.success ? [document.value] : []) };
  };
};

describe('isOfflineChosen', () =>
{
  it.each([
    { option: true, env: { RATTLEBELL_OFFLINE: 'off' }, chosen: true },
    { option: false, env: { RATTLEBELL_OFFLINE: '1' }, chosen: false },
    { option: null, env: { RATTLEBELL_OFFLINE: '1' }, chosen: true },
    { option: null, env: {}, chosen: false },
    { option: null, env: { RATTLEBELL_OFFLINE: 'OFF' }, chosen: false },
  ])('answers $chosen for the option $option and $env', (testCase) =>
  {
    expect(isOfflineChosen(testCase.option, testCase.env)).toBe(testCase.chosen);
  });
});

describe('findNotStoredError', () =>
{
  it('names every missing piece in one sentence, and answers null where none is missing', () =>
  {
    expect(findNotStoredError(['one', 'two', 'three'])?.message).toBe(
      'This run is offline, and this machine does not hold one, two, and three.',
    );
    expect(findNotStoredError([])).toBeNull();
  });
});

describe('formatOfflineAge', () =>
{
  it('names the time of the answers in UTC and how long ago that was', () =>
  {
    expect(formatOfflineAge(new Date('2026-12-20T14:03:59.000Z'), new Date('2026-12-28T15:00:00.000Z'))).toBe(
      'Offline: what the registry said comes from the store, as of 2026-12-20 14:03 UTC, 8 days ago.',
    );
  });
});

describe('collectMissingDocuments', () =>
{
  it('answers the outcome as it is, beside each missing document once and sorted', async () =>
  {
    const collected = await collectMissingDocuments(loadSpecDocument, async (loadDocument) =>
    {
      await Promise.all([missingName, storedName, otherMissingName, missingName].map(loadDocument));

      return { success: true, value: 'resolved' };
    });

    expect(collected).toEqual({
      outcome: { success: true, value: 'resolved' },
      missingTexts: ['the document of @acme/http', 'the document of strings'],
    });
  });
});

describe('nameEachMissingDocument', () =>
{
  it('names every document the resolution asked for and the store lacks, each once and sorted', async () =>
  {
    const outcome = await nameEachMissingDocument(
      loadSpecDocument,
      buildSpecResolution([missingName, storedName, otherMissingName, missingName]),
    );

    expect(getSpecError(outcome)).toMatchObject({
      code: 'not-stored',
      message:
        'This run is offline, and this machine does not hold the document of @acme/http and the document of strings.',
    });
  });

  it('passes on a success, also where the resolution did without a missing document', async () =>
  {
    const outcome = await nameEachMissingDocument(loadSpecDocument, async (loadDocument) =>
    {
      await loadDocument(missingName);

      return { success: true, value: 'resolved' };
    });

    expect(outcome).toEqual({ success: true, value: 'resolved' });
  });

  it('passes on another error as it is, beside a missing document', async () =>
  {
    const error: BellError = { code: 'version-unsatisfied', message: 'No version fits.', fix: 'Widen the range.' };

    const outcome = await nameEachMissingDocument(loadSpecDocument, async (loadDocument) =>
    {
      await loadDocument(missingName);

      return { success: false, error: error };
    });

    expect(outcome).toEqual({ success: false, error: error });
  });
});
