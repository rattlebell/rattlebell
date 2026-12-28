import { dirname, join } from 'node:path';

import { z } from 'zod';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ToolchainList } from '@rattlebell/contract/listed-toolchains';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { bellErrorSchema } from '@rattlebell/contract/errors';
import { toolchainListSchema } from '@rattlebell/contract/listed-toolchains';
import { packageDocumentSchema } from '@rattlebell/contract/package-document';

import { createFolder, deleteEntry } from './file-system.ts';
import { loadJsonFile, saveJsonFile } from './json-file.ts';

// An answer of the registry: the value, or that it knows no such thing.
export type SavedAnswer<T> = {
  // Before the request, so the record never claims to know of a later yank or refusal.
  loadedAt: Date;
  answer: BellResult<T>;
};

// Why a save left no new record.
export type RecordFault = {
  error: BellError;
  // Whether the record before it could not be deleted either, so a run offline would take the older answer.
  isOlderRecordLeft: boolean;
};

export type SavedAnswerFile<T> = {
  // null where the store holds none, and for a broken record, which a new load mends.
  load: () => Promise<BellResult<SavedAnswer<T> | null>>;
  save: (saved: SavedAnswer<T>, now: Date) => Promise<RecordFault | null>;
};

// The last answers of one registry that a run offline judges by.
export type RegistryRecords = {
  getPackageDocumentFile: (name: PackageName) => SavedAnswerFile<PackageDocument>;
  toolchainListFile: SavedAnswerFile<ToolchainList>;
};

// A dot name, which no package name can take, so it never meets a folder of the package store.
const RECORDS_FOLDER_NAME = '.registry';

const savedAnswerSchema = z.object({
  loadedAt: z.iso.datetime(),
  answer: z.discriminatedUnion('success', [
    z.object({ success: z.literal(true), value: z.unknown() }),
    z.object({ success: z.literal(false), error: bellErrorSchema.extend({ code: z.literal('not-found') }) }),
  ]),
});

const buildUnreadableRecordError = (filePath: string, systemCode: string): BellError =>
{
  return {
    code: 'file-system-failed',
    message:
      `rattlebell could not read the saved answer of the registry ${filePath}: the file system answered ${systemCode}.`,
    fix: `Make ${filePath} a file the current user can read, or delete it, then run the same command again.`,
  };
};

const createSavedAnswerFile = <T>(params: {
  filePath: string;
  valueSchema: z.ZodType<T>;
  isValueOfFile: (value: T) => boolean;
}): SavedAnswerFile<T> =>
{
  const load = async (): Promise<BellResult<SavedAnswer<T> | null>> =>
  {
    const outcome = await loadJsonFile({ filePath: params.filePath, schema: savedAnswerSchema });

    switch (outcome.kind)
    {
      case 'unreadable':
        return { success: false, error: buildUnreadableRecordError(params.filePath, outcome.systemCode) };
      case 'absent':
      case 'not-json':
      case 'invalid':
        return { success: true, value: null };
      case 'parsed':
      {
        const loadedAt = new Date(outcome.value.loadedAt);
        const { answer } = outcome.value;

        if (!answer.success)
        {
          return { success: true, value: { loadedAt: loadedAt, answer: answer } };
        }

        const value = params.valueSchema.safeParse(answer.value);

        return value.success && params.isValueOfFile(value.data)
          ? { success: true, value: { loadedAt: loadedAt, answer: { success: true, value: value.data } } }
          : { success: true, value: null };
      }
    }
  };

  const write = async (saved: SavedAnswer<T>): Promise<BellResult<null>> =>
  {
    // With the mode the package store gives its folders, since this may be the first folder in it.
    const created = await createFolder({ folderPath: dirname(params.filePath) });

    return created.success
      ? saveJsonFile({
        filePath: params.filePath,
        value: { loadedAt: saved.loadedAt.toISOString(), answer: saved.answer },
      })
      : created;
  };

  return {
    load: load,
    save: async (saved, now) =>
    {
      const kept = await load();
      const isKeptLater = kept.success
        && kept.value !== null
        && kept.value.loadedAt > saved.loadedAt
        // A clock set back leaves a record in the future, which would else stand until then.
        && kept.value.loadedAt <= now;

      if (isKeptLater)
      {
        return null;
      }

      const written = await write(saved);

      if (written.success)
      {
        return null;
      }

      const deleted = await deleteEntry({ action: 'delete the saved answer', path: params.filePath });
      const wasRecordAbsent = kept.success && kept.value === null;

      return { error: written.error, isOlderRecordLeft: !deleted.success && !wasRecordAbsent };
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
    getPackageDocumentFile: (name) =>
    {
      return createSavedAnswerFile({
        // The name of the crate, scope__name for a scoped package, holds only a-z, 0-9, and _.
        filePath: join(folderPath, 'packages', `${name}.json`),
        valueSchema: packageDocumentSchema,
        isValueOfFile: (document) => document.name === name,
      });
    },
    toolchainListFile: createSavedAnswerFile({
      filePath: join(folderPath, 'toolchains.json'),
      valueSchema: toolchainListSchema,
      isValueOfFile: () => true,
    }),
  };
};
