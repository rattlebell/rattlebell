// A step for each change, in the order of the changes: 0 where its packages start, and its last one where they stand now.
export type BisectState = number[];

// What moved, as the search knows it: by numbers alone.
export type SearchedChange = {
  // At least 1. The steps between are the versions published between the two ends.
  lastStep: number;
  // The changes that have to stand at their last step for this one to stand at its own, by their index, each of them
  // before this one. Closed: what one of them needs stands here too.
  needs: number[];
};

// none for a state that says nothing: no proof ended with a verdict, or none was possible.
export type StateAnswer = 'accepted' | 'refused' | 'none';

export type AnsweredState = {
  state: BisectState;
  answer: StateAnswer;
};

// A change that turns the answer. The two states differ in its step alone.
export type FoundChange = {
  index: number;
  // The last accepted state.
  goodState: BisectState;
  // The first refused one.
  badState: BisectState;
};

type BisectEndCurrentAccepted = {
  kind: 'current-accepted';
};

type BisectEndCurrentUnanswered = {
  kind: 'current-unanswered';
};

// The state with every change at step 0 is refused too. Also without a change, where it is the current one.
type BisectEndBaseRefused = {
  kind: 'base-refused';
};

type BisectEndBaseUnanswered = {
  kind: 'base-unanswered';
};

type BisectEndChangesUnanswered = {
  kind: 'changes-unanswered';
  // Those it can still be.
  indexes: number[];
};

export type BisectEndFound = {
  kind: 'found';
  // Several fail only together.
  found: [FoundChange, ...FoundChange[]];
  // One more of these may belong to them; empty where what was found fails by itself.
  openPartners: number[];
};

export type BisectEnd =
  | BisectEndCurrentAccepted
  | BisectEndCurrentUnanswered
  | BisectEndBaseRefused
  | BisectEndBaseUnanswered
  | BisectEndChangesUnanswered
  | BisectEndFound;

type BisectMoveProve = {
  kind: 'prove';
  state: BisectState;
};

type BisectMoveEnd = {
  kind: 'end';
  end: BisectEnd;
};

export type BisectMove = BisectMoveProve | BisectMoveEnd;
