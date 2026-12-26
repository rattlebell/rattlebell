import type { CheckResultDocument } from '@rattlebell/contract/checks';
import type { Readable } from 'node:stream';

type RegistryObjectLoadFound = {
  kind: 'found';
  body: Readable;
};

type RegistryObjectLoadFailed = {
  kind: 'failed';
  reason: string;
};

export type RegistryObjectLoad = RegistryObjectLoadFound | RegistryObjectLoadFailed;

type CheckResultSaveSaved = {
  kind: 'saved';
};

type CheckResultSaveFailed = {
  kind: 'failed';
  reason: string;
};

export type CheckResultSave = CheckResultSaveSaved | CheckResultSaveFailed;

// The port of the run onto the objects it reads from the registry bucket, by the keys of registry-layout.ts, and the
// one it writes.
export type PlatformCheckStorage = {
  // An abort of the signal ends the load and the body.
  loadRegistryObject: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad>;
  saveResultDocument: (document: CheckResultDocument) => Promise<CheckResultSave>;
};
