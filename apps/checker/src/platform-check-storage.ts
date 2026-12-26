import type { CheckResultDocument } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { Readable } from 'node:stream';

// The port of the run onto the objects it reads from the registry bucket, by the keys of registry-layout.ts, and the
// one it writes. A failure is its reason.
export type PlatformCheckStorage = {
  // An abort of the signal ends the load and the body.
  loadRegistryObject: (key: string, signal: AbortSignal) => Promise<Result<Readable, string>>;
  saveResultDocument: (document: CheckResultDocument) => Promise<Result<null, string>>;
};
