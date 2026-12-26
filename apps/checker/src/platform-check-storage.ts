import type { CheckResultDocument } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Readable } from 'node:stream';

// The bytes of an object of the registry, or the reason why there are none.
export type RegistryObjectLoad = Result<Readable, string>;

export type CheckObjectSave = Result<null, string>;

export type ProgramFile = {
  name: ProgramName;
  bytes: Buffer;
};

// The port of the run onto the objects it reads from the registry bucket, by the keys of registry-layout.ts, and those
// it writes, into the one folder of its check.
export type PlatformCheckStorage = {
  // An abort of the signal ends the load and the body.
  loadRegistryObject: (key: string, signal: AbortSignal) => Promise<RegistryObjectLoad>;
  // An abort of the signal ends the save.
  saveProgram: (program: ProgramFile, signal: AbortSignal) => Promise<CheckObjectSave>;
  // The last save of a check, since the registry reads the check as answered once the document stands.
  saveResultDocument: (document: CheckResultDocument) => Promise<CheckObjectSave>;
};
