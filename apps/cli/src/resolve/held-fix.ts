import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { RangeRequirement } from '@rattlebell/resolver/search';
import type { AcceptanceRefusal, RefusedVersion, ReleaseAgeWait } from '@rattlebell/resolver/version-refusals';

import type { HeldBackWaiver, ProjectRangeChange } from './resolution-errors.ts';

type HeldFixAge = {
  wait: ReleaseAgeWait;
  // What minimumReleaseAgeExclude needs for the graph to stand now.
  entries: string[];
};

type HeldFixReasonTooYoung = {
  kind: 'too-young';
  version: Version;
  releaseAge: HeldFixAge;
};

type HeldFixReasonOutOfRange = {
  kind: 'out-of-range';
  version: Version;
  rangeChanges: ProjectRangeChange[];
  // null where the ranges alone hold the version back.
  releaseAge: HeldFixAge | null;
};

type HeldFixReasonKeptOut = {
  kind: 'kept-out';
  version: Version;
  // The ranges of registry packages, which no change of the project mends.
  requirements: RangeRequirement[];
};

type HeldFixReasonYanked = {
  kind: 'yanked';
  versions: Version[];
};

type HeldFixReasonNotAccepted = {
  kind: 'not-accepted';
  versions: RefusedVersion<AcceptanceRefusal>[];
  // For the user alone, who decides to build with such a version, so it never stands among the steps.
  waiver: HeldBackWaiver;
  // What keeps the version out beside the platform and which no waiver lifts; empty where the waiver is enough.
  requirements: RangeRequirement[];
};

// An advisory reaches every published version, or every newer one where the fix took an older version.
type HeldFixReasonNonePublished = {
  kind: 'none-published';
};

type HeldFixReasonNoGraph = {
  kind: 'no-graph';
  version: Version;
  // Whether the search ran out of tries, so a graph may still exist.
  hasGivenUp: boolean;
};

// Why no version without an advisory took the place of a locked one.
export type HeldFixReason =
  | HeldFixReasonTooYoung
  | HeldFixReasonOutOfRange
  | HeldFixReasonKeptOut
  | HeldFixReasonYanked
  | HeldFixReasonNotAccepted
  | HeldFixReasonNonePublished
  | HeldFixReasonNoGraph;

type FixStepCommand = {
  kind: 'command';
  command: string;
};

type FixStepEdit = {
  kind: 'edit';
  // A sentence.
  text: string;
};

export type FixStep = FixStepCommand | FixStepEdit;

export type HeldFix = {
  name: PackageName;
  lockedVersion: Version;
  // The older version the fix moves it to meanwhile; null where it stays locked.
  tookVersion: Version | null;
  reason: HeldFixReason;
  // In the order to take them; empty where only the owner of a package or the waiver of the reason helps.
  steps: FixStep[];
};

// Why the fix is held, as the first text, with the waiver where one helps, then the steps. Each is one line of prose,
// with every command in backticks.
export const listHeldFixTexts = (held: HeldFix): string[] =>
{
  return held.steps.map((step) => step.kind === 'command' ? `Run \`${step.command}\`.` : step.text);
};
