import type { SourcePlace } from '@rattlebell/contract/checks';
import type { MUTATION_KINDS } from '@rattlebell/contract/commands';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { SourceFunction, SourceRange } from '@rattlebell/proof-system/proof-system';

export type MutationKind = (typeof MUTATION_KINDS)[number];

type MutatedFunction = Pick<SourceFunction, 'path' | 'proofName' | 'isConst'> & {
  // Whether a hand-written proof shows that its calls of itself end. A change that drops the last such call also breaks
  // that proof of every function it calls itself through.
  hasSizeProof: boolean;
};

// One small change of the body of one function.
export type Mutant = {
  mutatedFunction: MutatedFunction;
  kind: MutationKind;
  // Where the change starts, in a file of the root package.
  place: SourcePlace;
  // The bytes of that file it replaces.
  range: SourceRange;
  // The text of those bytes.
  original: string;
  replacement: string;
};

type MutantOutcomeCaught = {
  state: 'caught';
  // What refused it.
  message: string;
  place: SourcePlace | null;
};

type MutantOutcomeSurvived = {
  state: 'survived';
};

type MutantOutcomeNotCompiled = {
  state: 'not-compiled';
  message: string;
};

type MutantOutcomeUndecided = {
  state: 'undecided';
  message: string;
};

export type MutantOutcome =
  | MutantOutcomeCaught
  | MutantOutcomeSurvived
  | MutantOutcomeNotCompiled
  | MutantOutcomeUndecided;

export type SettledMutant = {
  mutant: Mutant;
  outcome: MutantOutcome;
};

export type UnmutatedFunction = {
  path: string;
  place: SourcePlace;
  // unreadable-body is a gap of bell, no-mutant a fact about the code.
  reason: 'no-contract' | 'no-body' | 'unreadable-body' | 'no-mutant';
};

export type ListedMutant = Pick<Mutant, 'kind' | 'place' | 'original' | 'replacement'> & {
  functionPath: string;
};

export type ReportedMutant = ListedMutant & {
  // null for one left untried.
  outcome: MutantOutcome | null;
};

export type MutationShard = { index: number; count: number; };

export type MutationReport = {
  // The chosen kinds in the order of the call, once each. Absent where all kinds count by default.
  kinds?: MutationKind[];
  // totalCount counts the selected changes of every shard together, before --max-mutants.
  shard?: MutationShard & { totalCount: number; };
  // The original project. Places are relative to it even when a proof runs on a copy.
  projectFolder: string;
  name: PackageName;
  version: Version;
  unmutatedFunctions: UnmutatedFunction[];
};

export type MutationList = MutationReport & {
  listed: true;
  // In this shard, before --max-mutants.
  availableCount: number;
  // The chosen changes, in the order bell takes them.
  mutants: ListedMutant[];
};

export type MutateResult = MutationReport & {
  listed?: false;
  sarifFile?: string;
  // Every change in this shard, in the order of the source.
  mutants: ReportedMutant[];
  // What left mutants untried; null where each was tried.
  stoppedBy: 'max-mutants' | 'timeout' | 'interrupt' | null;
  failsOnSurvivors: boolean;
};
