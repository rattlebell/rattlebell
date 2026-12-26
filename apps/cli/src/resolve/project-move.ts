import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { JsonFileOutcome } from '../lib/json-file.ts';

import { compilerCommitSchema } from '@rattlebell/contract/compilers';
import { projectManifestSchema } from '@rattlebell/contract/manifest';

import { parseJsonValue } from './json-text.ts';

// The one format before the one lockfileFormat2Schema reads.
const OLD_LOCKFILE_FORMAT_VERSION = 1;

// What of the files of a project is from before bell 0.9.0.
export type ProjectMove = {
  // The commit that was the whole pin.
  oldPin: string | null;
  hasOldLockfile: boolean;
};

type ProjectFileOutcomes = {
  manifest: JsonFileOutcome<ProjectManifest>;
  lockfile: JsonFileOutcome<LockfileFormat2>;
};

type ProjectMovePlan = ProjectFileOutcomes & {
  move: ProjectMove;
};

// The refused JSON of a file by its keys; null for every other outcome, and for JSON that is no object.
const getRefusedObject = (outcome: JsonFileOutcome<unknown>): Record<string, unknown> | null =>
{
  if (outcome.kind !== 'invalid' || typeof outcome.json !== 'object' || outcome.json === null)
  {
    return null;
  }

  return { ...outcome.json };
};

// How the files of a project count when it moves over: a pin that is a commit alone as no pin, and a lockfile of the
// old format as none. Every other fault stays, so a manifest with one beside its old pin is still invalid.
export const planProjectMove = (files: ProjectFileOutcomes): ProjectMovePlan =>
{
  const refusedManifest = getRefusedObject(files.manifest);
  const oldPin = compilerCommitSchema.safeParse(refusedManifest?.['rattle']).data ?? null;
  const hasOldLockfile = getRefusedObject(files.lockfile)?.['formatVersion'] === OLD_LOCKFILE_FORMAT_VERSION;

  return {
    manifest: oldPin === null
      ? files.manifest
      : parseJsonValue({ ...refusedManifest, rattle: null }, projectManifestSchema),
    lockfile: hasOldLockfile ? { kind: 'absent' } : files.lockfile,
    move: { oldPin: oldPin, hasOldLockfile: hasOldLockfile },
  };
};
