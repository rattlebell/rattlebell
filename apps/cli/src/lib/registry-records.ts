import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import type { BellError, BellResult, Result } from '@rattlebell/contract/errors';
import type { ToolchainList } from '@rattlebell/contract/listed-toolchains';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { bellErrorSchema } from '@rattlebell/contract/errors';
import { toolchainListSchema } from '@rattlebell/contract/listed-toolchains';
import { getPackageScope } from '@rattlebell/contract/names';
import { packageDocumentSchema } from '@rattlebell/contract/package-document';

import type { JsonFileSchema } from '../resolve/json-text.ts';

import {
  ABSENT_SYSTEM_CODES,
  attemptFileSystemCallTolerating,
  closeFolderIfCanBePrivate,
  createFolder,
  deleteEntry,
} from './file-system.ts';
import { buildUnreadableFileError, loadJsonFile, saveJsonFile } from './json-file.ts';

const notFoundErrorSchema = bellErrorSchema.extend({ code: z.literal('not-found') });

// What the registry says about a thing: the value, or that it knows no such thing.
export type RegistryAnswer<T> = Result<T, z.infer<typeof notFoundErrorSchema>>;

export type SavedAnswer<T> = {
  // Before the request, so the record never claims to know of a later yank or refusal.
  loadedAt: Date;
  answer: RegistryAnswer<T>;
};

// Why a run offline would not take the answer of a save.
export type RecordFault = {
  error: BellError;
  // Whether a run offline would take an answer from before this one.
  isOlderRecordLeft: boolean;
};

type AnswerToSave<T> = SavedAnswer<T> & {
  // Of the package the answer is about: with true, the store closes itself to other users before it takes the value.
  canBePrivate: boolean;
  now: () => Date;
};

export type SavedAnswers<T> = {
  // null where the store holds none, and for a broken record, which a new load mends.
  load: () => Promise<BellResult<SavedAnswer<T> | null>>;
  save: (params: AnswerToSave<T>) => Promise<RecordFault | null>;
};

// The last answers of one registry that a run offline judges by.
export type RegistryRecords = {
  getPackageDocumentAnswers: (name: PackageName) => SavedAnswers<PackageDocument>;
  toolchainListAnswers: SavedAnswers<ToolchainList>;
};

// A dot name, which no package name can take, so it never meets a folder of the package store.
const RECORDS_FOLDER_NAME = '.registry';

// Null for a failure that says nothing about the thing, such as an unreachable registry.
export const findRegistryAnswer = <T>(result: BellResult<T>): RegistryAnswer<T> | null =>
{
  if (result.success)
  {
    return result;
  }

  const error = notFoundErrorSchema.safeParse(result.error);

  return error.success ? { success: false, error: error.data } : null;
};

const buildSavedAnswerSchema = <T>(valueSchema: z.ZodType<T>) =>
{
  return z.object({
    loadedAt: z.iso.datetime().transform((text) => new Date(text)),
    answer: z.discriminatedUnion('success', [
      z.object({ success: z.literal(true), value: valueSchema }),
      z.object({ success: z.literal(false), error: notFoundErrorSchema }),
    ]),
  });
};

// Null for another file, such as the temporary file of a save. Fifteen digits keep the number exact.
const parseLoadTime = (fileName: string): number | null =>
{
  const digits = /^([1-9]\d{0,14})\.json$/u.exec(fileName)?.[1];

  return digits === undefined ? null : Number(digits);
};

// One file per answer, named by its loadedAt in milliseconds, so of two runs at once neither replaces the answer of the
// other, and the latest one counts.
const buildSavedAnswers = <T>(params: {
  storeFolderPath: string;
  // Below the store.
  folderPath: string;
  schema: JsonFileSchema<SavedAnswer<T>>;
}): SavedAnswers<T> =>
{
  const getFilePath = (loadTime: number): string =>
  {
    return join(params.folderPath, `${loadTime}.json`);
  };

  const listLoadTimes = async (): Promise<BellResult<number[]>> =>
  {
    const fileNames = await attemptFileSystemCallTolerating({
      action: 'list the folder',
      path: params.folderPath,
      toleratedSystemCodes: ABSENT_SYSTEM_CODES,
      call: () => readdir(params.folderPath),
    });

    return fileNames.success
      ? { success: true, value: (fileNames.value ?? []).map(parseLoadTime).filter((loadTime) => loadTime !== null) }
      : fileNames;
  };

  const loadLatest = async (goneLoadTime: number | null): Promise<BellResult<SavedAnswer<T> | null>> =>
  {
    const loadTimes = await listLoadTimes();

    if (!loadTimes.success)
    {
      return loadTimes;
    }

    const latestLoadTime = loadTimes.value.length === 0 ? null : Math.max(...loadTimes.value);

    // Listed again although it is gone, such as a link that leads nowhere, it is a broken record.
    if (latestLoadTime === null || latestLoadTime === goneLoadTime)
    {
      return { success: true, value: null };
    }

    const filePath = getFilePath(latestLoadTime);
    const outcome = await loadJsonFile({ filePath: filePath, schema: params.schema });

    switch (outcome.kind)
    {
      case 'unreadable':
        return {
          success: false,
          error: buildUnreadableFileError({
            filePath: filePath,
            systemCode: outcome.systemCode,
            fileText: 'the saved answer of the registry',
            remedyText: `Make ${filePath} a file the current user can read, or delete it`,
          }),
        };
      case 'absent':
        // The save of another run deleted it since the listing.
        return loadLatest(latestLoadTime);
      case 'not-json':
      case 'invalid':
        return { success: true, value: null };
      case 'parsed':
        return { success: true, value: outcome.value };
    }
  };

  const write = async (saved: AnswerToSave<T>): Promise<BellResult<null>> =>
  {
    // A not-found holds nothing of a package, so it closes no store.
    const closed = await closeFolderIfCanBePrivate({
      folderPath: params.storeFolderPath,
      canBePrivate: saved.canBePrivate && saved.answer.success,
    });

    if (!closed.success)
    {
      return closed;
    }

    // With the mode the package store gives its folders, since this may be the first folder in it.
    const created = await createFolder({ folderPath: params.folderPath });

    return created.success
      ? saveJsonFile({
        filePath: getFilePath(saved.loadedAt.getTime()),
        value: { loadedAt: saved.loadedAt.toISOString(), answer: saved.answer },
      })
      : created;
  };

  // The error of a superseded answer that a run offline would still take, or null.
  const deleteSupersededFiles = async (savedLoadTime: number, now: () => Date): Promise<BellError | null> =>
  {
    const loadTimes = await listLoadTimes();

    if (!loadTimes.success)
    {
      return loadTimes.error;
    }

    // Read after the listing, so no answer another run saved meanwhile counts as from the future.
    const currentTime = now().getTime();
    const isSuperseded = (loadTime: number): boolean =>
    {
      // A clock set back leaves a record in the future, which would else stand until then.
      return loadTime < savedLoadTime || (loadTime > currentTime && loadTime !== savedLoadTime);
    };
    const latestStandingLoadTime = Math.max(...loadTimes.value.filter((loadTime) => !isSuperseded(loadTime)));
    const errors: BellError[] = [];

    for (const loadTime of loadTimes.value.filter(isSuperseded))
    {
      const deleted = await deleteEntry({ action: 'delete the saved answer', path: getFilePath(loadTime) });

      if (!deleted.success && loadTime > latestStandingLoadTime)
      {
        errors.push(deleted.error);
      }
    }

    return errors[0] ?? null;
  };

  return {
    load: () => loadLatest(null),
    save: async (saved) =>
    {
      const written = await write(saved);
      // Also after a failed write: the registry gave this answer after the ones deleted here, so a run offline
      // finds no answer rather than judging by an older one, which could hide a yank or a refusal.
      const supersededFileError = await deleteSupersededFiles(saved.loadedAt.getTime(), saved.now);

      if (!written.success)
      {
        return { error: written.error, isOlderRecordLeft: supersededFileError !== null };
      }

      return supersededFileError === null ? null : { error: supersededFileError, isOlderRecordLeft: true };
    },
  };
};

// The registry answers not-found for a missing right as well as for a missing package, so for a scoped name it says
// nothing against the document an earlier run read, such as one from before a login ran out.
const keepValueOnNotFound = <T>(savedAnswers: SavedAnswers<T>): SavedAnswers<T> =>
{
  return {
    load: savedAnswers.load,
    save: async (params) =>
    {
      const standing = params.answer.success ? null : await savedAnswers.load();

      if (standing === null)
      {
        return savedAnswers.save(params);
      }

      if (!standing.success)
      {
        return { error: standing.error, isOlderRecordLeft: false };
      }

      return standing.value?.answer.success === true ? null : savedAnswers.save(params);
    },
  };
};

export const createRegistryRecords = (params: {
  // Of the package store, which a CI job caches, so the answers travel with the packages.
  storeFolderPath: string;
  // The origin.
  registryUrl: string;
}): RegistryRecords =>
{
  const folderPath = join(params.storeFolderPath, RECORDS_FOLDER_NAME, encodeURIComponent(params.registryUrl));

  return {
    getPackageDocumentAnswers: (name) =>
    {
      const savedAnswers = buildSavedAnswers({
        storeFolderPath: params.storeFolderPath,
        // The name of the crate, scope__name for a scoped package, holds only a-z, 0-9, and _.
        folderPath: join(folderPath, 'packages', name),
        schema: buildSavedAnswerSchema(packageDocumentSchema.refine((document) => document.name === name)),
      });

      return getPackageScope(name) === null ? savedAnswers : keepValueOnNotFound(savedAnswers);
    },
    toolchainListAnswers: buildSavedAnswers({
      storeFolderPath: params.storeFolderPath,
      folderPath: join(folderPath, 'toolchains'),
      schema: buildSavedAnswerSchema(toolchainListSchema),
    }),
  };
};
