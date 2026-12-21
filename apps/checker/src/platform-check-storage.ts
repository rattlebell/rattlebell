import type { PlatformCheckResultDocument } from '@rattlebell/contract/platform-checks';
import type { Readable } from 'node:stream';

type RegistryObjectLoadFound = {
  kind: 'found';
  body: Readable;
  // null when the store named no length.
  contentLength: number | null;
};

type RegistryObjectLoadNotFound = {
  kind: 'not-found';
};

type RegistryObjectLoadFailed = {
  kind: 'failed';
  reason: string;
};

export type RegistryObjectLoad = RegistryObjectLoadFound | RegistryObjectLoadNotFound | RegistryObjectLoadFailed;

type PlatformCheckResultSaveSaved = {
  kind: 'saved';
};

type PlatformCheckResultSaveFailed = {
  kind: 'failed';
  reason: string;
};

export type PlatformCheckResultSave = PlatformCheckResultSaveSaved | PlatformCheckResultSaveFailed;

// The port of the run onto the objects it reads from the registry bucket, by the keys of registry-layout.ts, and the
// one it writes.
export type PlatformCheckStorage = {
  loadRegistryObject: (key: string) => Promise<RegistryObjectLoad>;
  saveResultDocument: (document: PlatformCheckResultDocument) => Promise<PlatformCheckResultSave>;
};
