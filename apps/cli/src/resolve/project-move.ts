import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { JsonFileOutcome } from '../lib/json-file.ts';
import type { JsonFileSchema } from './json-text.ts';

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

export const hasOldProjectFile = (move: ProjectMove): boolean =>
{
  return move.oldPin !== null || move.hasOldLockfile;
};

type ProjectFileOutcomes = {
  manifest: JsonFileOutcome<ProjectManifest>;
  lockfile: JsonFileOutcome<LockfileFormat2>;
};

type ProjectMovePlan = ProjectFileOutcomes & {
  move: ProjectMove;
};

const isJsonObject = (json: unknown): json is Record<string, unknown> =>
{
  return typeof json === 'object' && json !== null && !Array.isArray(json);
};

const removeManifestPin = (json: unknown): unknown =>
{
  return isJsonObject(json) ? { ...json, rattle: null } : json;
};

// The manifest of a package whose pin does not count, read as if it held none, so a pin of any form is no fault.
export const unpinnedManifestSchema: JsonFileSchema<ProjectManifest> = {
  safeParse: (json) =>
  {
    return projectManifestSchema.safeParse(removeManifestPin(json));
  },
};

const getRefusedField = (outcome: JsonFileOutcome<unknown>, name: string): unknown =>
{
  return outcome.kind === 'invalid' && isJsonObject(outcome.json) ? outcome.json[name] : null;
};

// How the files of a project count when it moves over: a pin that is a commit alone as no pin, and a lockfile of the
// old format as none. Every other fault stays, so a manifest with one beside its old pin is still invalid.
export const planProjectMove = (files: ProjectFileOutcomes): ProjectMovePlan =>
{
  const oldPin = compilerCommitSchema.safeParse(getRefusedField(files.manifest, 'rattle')).data ?? null;
  const hasOldLockfile = getRefusedField(files.lockfile, 'formatVersion') === OLD_LOCKFILE_FORMAT_VERSION;

  return {
    manifest: files.manifest.kind === 'invalid' && oldPin !== null
      ? parseJsonValue(removeManifestPin(files.manifest.json), projectManifestSchema)
      : files.manifest,
    lockfile: hasOldLockfile ? { kind: 'absent' } : files.lockfile,
    move: { oldPin: oldPin, hasOldLockfile: hasOldLockfile },
  };
};
