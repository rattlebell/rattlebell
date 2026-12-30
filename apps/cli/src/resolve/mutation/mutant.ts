import type { SourcePlace } from '@rattlebell/contract/checks';
import type { MutantOutcome, MutationKind } from '@rattlebell/contract/mutate-command';
import type { SourceFunction, SourceRange } from '@rattlebell/proof-system/proof-system';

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

export type SettledMutant = {
  mutant: Mutant;
  outcome: MutantOutcome;
};
