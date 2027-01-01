import type { PlatformCheckTask } from '@rattlebell/contract/checks';

import type { CheckObject, PlatformCheckStorage } from './platform-check-storage.ts';

import { readFile } from 'node:fs/promises';

import {
  buildPlatformCheckObjectKey,
  platformCheckCallerIdSchema,
  platformCheckResultFolderSchema,
} from '@rattlebell/contract/checks';

const specTask: PlatformCheckTask = {
  resultFolder: platformCheckResultFolderSchema.parse('runs/2026-12-21'),
  callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f1c2b7e'),
};

export type SpecSavedObject = {
  // Below the folder of the check.
  path: string;
  contentType: string;
  body: CheckObject['body'];
  bytes: Buffer;
};

export type SpecObjectStorage = Pick<PlatformCheckStorage, 'saveObject'> & {
  // Every one it was asked to save, a refused one included.
  askedPaths: string[];
  // In the order of the saves.
  savedObjects: SpecSavedObject[];
};

// Keeps what it is given. It loads without vitest, since the image runs checks against it too.
export const createSpecObjectStorage = (
  // Answers why the storage does not take the object of a path; null for one it takes.
  refuseSave?: (path: string) => string | null,
): SpecObjectStorage =>
{
  const askedPaths: string[] = [];
  const savedObjects: SpecSavedObject[] = [];

  return {
    askedPaths: askedPaths,
    savedObjects: savedObjects,
    saveObject: async ({ buildKey, body, contentType }, signal) =>
    {
      const path = buildKey(specTask).slice(buildPlatformCheckObjectKey(specTask, '').length);

      askedPaths.push(path);

      const refusal = signal?.aborted === true ? 'AbortError' : refuseSave?.(path) ?? null;

      if (refusal !== null)
      {
        return { success: false, error: refusal };
      }

      savedObjects.push({
        path: path,
        contentType: contentType,
        body: body,
        bytes: body.kind === 'file' ? await readFile(body.filePath) : Buffer.from(body.bytes),
      });

      return { success: true, value: null };
    },
  };
};
