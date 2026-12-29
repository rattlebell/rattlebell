// A step for each change, in the order of the changes: 0 where its packages start, and its last one where they stand now.
export type BisectState = number[];

// What moved, as the search knows it: by numbers alone.
export type SearchedChange = {
  // At least 1. The steps between are the versions tried between the two ends.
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

// The current state is accepted.
export type BisectEndNothingBroken = {
  kind: 'nothing-broken';
};

export type BisectEndCurrentUnanswered = {
  kind: 'current-unanswered';
};

// The state with every change at step 0 is refused too. Also without a change, where it is the current one.
type BisectEndBaseRefused = {
  kind: 'base-refused';
};

// The state with every change at step 0 has no answer.
export type BisectEndEarlierUnanswered = {
  kind: 'earlier-unanswered';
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

export type BisectEndWithoutFind =
  | BisectEndNothingBroken
  | BisectEndCurrentUnanswered
  | BisectEndBaseRefused
  | BisectEndEarlierUnanswered
  | BisectEndChangesUnanswered;

export type BisectEnd = BisectEndWithoutFind | BisectEndFound;

type BisectMoveProve = {
  kind: 'prove';
  // The one to ask about next.
  state: BisectState;
};

export type BisectMove = BisectMoveProve | BisectEnd;

// null for a state nobody was asked about yet.
type FindAnswer = (state: BisectState) => StateAnswer | null;

// Every state between the two, if any, has the answer none.
type TurnSearchSettled = {
  kind: 'settled';
  // Its place in the row, and that of the refused one.
  goodAt: number;
  goodState: BisectState;
  badAt: number;
  badState: BisectState;
};

type TurnSearch = BisectMoveProve | TurnSearchSettled;

// A change whose arrival turned an accepted state into this refused one. Which of its steps does stays open.
type TurningChange = {
  index: number;
  badState: BisectState;
};

type TurningChangeSearchSettled = {
  kind: 'settled';
  turning: [TurningChange, ...TurningChange[]];
  openPartners: number[];
};

type TurningChangeSearch = BisectMoveProve | BisectEndChangesUnanswered | TurningChangeSearchSettled;

export const isSameState = (left: BisectState, right: BisectState): boolean =>
{
  return left.every((step, i) => step === right[i]);
};

// The halving of a row of states whose first one is accepted and whose last one is refused. Its place follows from the
// answers alone, so no call has to remember one before it.
const findTurn = (states: BisectState[], findAnswer: FindAnswer): TurnSearch =>
{
  const badAt = states.findIndex((state) => findAnswer(state) === 'refused');
  const goodAt = states.slice(0, Math.max(badAt, 0)).findLastIndex((state) => findAnswer(state) === 'accepted');
  const goodState = states[goodAt];
  const badState = states[badAt];

  if (goodState === undefined || badState === undefined)
  {
    throw new Error('The search halves a row of states without an accepted one before a refused one.');
  }

  const openStates = states.slice(goodAt + 1, badAt).filter((state) => findAnswer(state) === null);
  const middleState = openStates[Math.floor(openStates.length / 2)];

  return middleState === undefined
    ? { kind: 'settled', goodAt: goodAt, goodState: goodState, badAt: badAt, badState: badState }
    : { kind: 'prove', state: middleState };
};

// The changes at these indexes stand at their last step, and every other one at its start.
const buildStandingState = (changes: SearchedChange[], standing: Set<number>): BisectState =>
{
  return changes.map((change, i) => standing.has(i) ? change.lastStep : 0);
};

const collectStandingIndexes = (changes: SearchedChange[], indexes: number[]): Set<number> =>
{
  return new Set(indexes.flatMap((index) => [...(changes[index]?.needs ?? []), index]));
};

// The changes before the index that do not stand yet.
const listCandidateIndexes = (standing: Set<number>, beforeIndex: number): number[] =>
{
  return Array.from({ length: beforeIndex }, (_, i) => i).filter((i) => !standing.has(i));
};

// Each round finds one change, on top of those the rounds before it found.
const searchTurningChanges = (params: {
  changes: SearchedChange[];
  findAnswer: FindAnswer;
  // Together with what they need, they are accepted.
  known: TurningChange[];
  // With every change before this index beside them, they are refused.
  beforeIndex: number;
}): TurningChangeSearch =>
{
  const standing = collectStandingIndexes(params.changes, params.known.map((change) => change.index));
  const candidates = listCandidateIndexes(standing, params.beforeIndex);
  const prefixStates = Array.from({ length: candidates.length + 1 }, (_, count) =>
  {
    return buildStandingState(params.changes, new Set([...standing, ...candidates.slice(0, count)]));
  });
  const turn = findTurn(prefixStates, params.findAnswer);

  if (turn.kind === 'prove')
  {
    return turn;
  }

  const openIndexes = candidates.slice(turn.goodAt, turn.badAt);
  const [index, ...furtherIndexes] = openIndexes;
  const [firstKnown, ...furtherKnown] = params.known;

  if (index === undefined || furtherIndexes.length > 0)
  {
    return firstKnown === undefined
      ? { kind: 'changes-unanswered', indexes: openIndexes }
      : { kind: 'settled', turning: [firstKnown, ...furtherKnown], openPartners: openIndexes };
  }

  const found: TurningChange = { index: index, badState: turn.badState };
  const turning: [TurningChange, ...TurningChange[]] = firstKnown === undefined
    ? [found]
    : [firstKnown, ...furtherKnown, found];
  const turningStanding = collectStandingIndexes(params.changes, turning.map((change) => change.index));
  const aloneState = buildStandingState(params.changes, turningStanding);

  switch (params.findAnswer(aloneState))
  {
    case null:
      return { kind: 'prove', state: aloneState };
    case 'refused':
      return { kind: 'settled', turning: turning, openPartners: [] };
    case 'none':
      return { kind: 'settled', turning: turning, openPartners: listCandidateIndexes(turningStanding, index) };
    case 'accepted':
      return searchTurningChanges({ ...params, known: turning, beforeIndex: index });
  }
};

// The states that differ from the refused one in the step of the turning change alone.
const searchTurningStep = (params: {
  changes: SearchedChange[];
  findAnswer: FindAnswer;
  turning: TurningChange;
}): TurnSearch =>
{
  const { index, badState } = params.turning;
  const stepStates = Array.from({ length: (params.changes[index]?.lastStep ?? 0) + 1 }, (_, step) =>
  {
    return badState.with(index, step);
  });

  return findTurn(stepStates, params.findAnswer);
};

// Between a base that is accepted and a current state that is refused.
const findMoveBetween = (changes: SearchedChange[], findAnswer: FindAnswer): BisectMove =>
{
  const search = searchTurningChanges({
    changes: changes,
    findAnswer: findAnswer,
    known: [],
    beforeIndex: changes.length,
  });

  if (search.kind !== 'settled')
  {
    return search;
  }

  const found: FoundChange[] = [];

  for (const turning of search.turning)
  {
    const turn = searchTurningStep({ changes: changes, findAnswer: findAnswer, turning: turning });

    if (turn.kind !== 'settled')
    {
      return turn;
    }

    found.push({ index: turning.index, goodState: turn.goodState, badState: turn.badState });
  }

  const [firstFound, ...furtherFound] = found;

  if (firstFound === undefined)
  {
    throw new Error('The search settled without a change that turns the answer.');
  }

  return { kind: 'found', found: [firstFound, ...furtherFound], openPartners: search.openPartners };
};

// Every change at its start.
export const buildBaseState = (changes: SearchedChange[]): BisectState =>
{
  return changes.map(() => 0);
};

// Every change at its last step.
const buildCurrentState = (changes: SearchedChange[]): BisectState =>
{
  return changes.map((change) => change.lastStep);
};

// Which end of the search the state is, null for one between them. Where nothing moved, both ends are one state, the
// current one.
export const findStateEnd = (changes: SearchedChange[], state: BisectState): 'current' | 'base' | null =>
{
  if (isSameState(state, buildCurrentState(changes)))
  {
    return 'current';
  }

  return isSameState(state, buildBaseState(changes)) ? 'base' : null;
};

// The caller asks for a state, adds its answer, and calls again until the search ends.
export const findNextMove = (changes: SearchedChange[], answered: AnsweredState[]): BisectMove =>
{
  const findAnswer: FindAnswer = (state) =>
  {
    return answered.find((candidate) => isSameState(candidate.state, state))?.answer ?? null;
  };
  const currentState = buildCurrentState(changes);
  const baseState = buildBaseState(changes);

  switch (findAnswer(currentState))
  {
    case null:
      return { kind: 'prove', state: currentState };
    case 'accepted':
      return { kind: 'nothing-broken' };
    case 'none':
      return { kind: 'current-unanswered' };
    case 'refused':
      break;
  }

  switch (findAnswer(baseState))
  {
    case null:
      return { kind: 'prove', state: baseState };
    case 'refused':
      return { kind: 'base-refused' };
    case 'none':
      return { kind: 'earlier-unanswered' };
    case 'accepted':
      return findMoveBetween(changes, findAnswer);
  }
};

const countHalvings = (count: number): number =>
{
  return Math.ceil(Math.log2(count));
};

// Where one change is at fault and every state has a verdict.
export const countProofsAtMost = (changes: SearchedChange[]): number =>
{
  if (changes.length === 0)
  {
    return 1;
  }

  const aloneProofCount = changes.length > 1 ? 1 : 0;
  const stepProofCount = Math.max(...changes.map((change) => countHalvings(change.lastStep)));

  // Both ends, the change, the change alone, and its step.
  return 2 + countHalvings(changes.length) + aloneProofCount + stepProofCount;
};
