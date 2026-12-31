import type { PlatformCheckTask } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { Readable } from 'node:stream';

// The bytes of an object of the registry, or the reason why there are none.
export type RegistryObjectLoad = Result<Readable, string>;

export type CheckObjectSave = Result<null, string>;

type CheckObjectBodyBytes = {
  kind: 'bytes';
  bytes: string | Buffer;
};

// A file no other user can change, which is never whole in memory. The storage refuses other bytes than those of the
// integrity.
type CheckObjectBodyFile = SizedIntegrity & {
  kind: 'file';
  filePath: string;
};

export type CheckObject = {
  // One of the key builders of the contract, which the storage calls, since it alone knows the task.
  buildKey: (task: PlatformCheckTask) => string;
  body: CheckObjectBodyBytes | CheckObjectBodyFile;
  contentType: string;
};

// The port of the run onto the objects it reads from the registry bucket, by the keys of registry-layout.ts, and those
// it writes, into the one folder of its check.
export type PlatformCheckStorage = {
  // An abort of the signal ends the load and the body.
  loadRegistryObject: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad>;
  // An abort of the signal ends the save; null for a save nothing ends early.
  saveObject: (object: CheckObject, signal: AbortSignal | null) => Promise<CheckObjectSave>;
};
