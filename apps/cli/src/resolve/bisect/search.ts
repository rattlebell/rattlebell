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

// null for a state nobody was asked about yet.
type FindAnswer = (state: BisectState) => StateAnswer | null;

type TurnSearchOpen = {
  kind: 'open';
  // The one to ask about next.
  state: BisectState;
};

// Every state between the two, if any, has the answer none.
type TurnSearchSettled = {
  kind: 'settled';
  // Its place in the row, and that of the refused one.
  goodAt: number;
  goodState: BisectState;
  badAt: number;
  badState: BisectState;
};

type TurnSearch = TurnSearchOpen | TurnSearchSettled;

// A change whose arrival turned an accepted state into this refused one.
type Culprit = {
  index: number;
  badState: BisectState;
};

type CulpritSearchOpen = {
  kind: 'open';
  state: BisectState;
};

type CulpritSearchUnanswered = {
  kind: 'unanswered';
  indexes: number[];
};

type CulpritSearchSettled = {
  kind: 'settled';
  culprits: [Culprit, ...Culprit[]];
  openPartners: number[];
};

type CulpritSearch = CulpritSearchOpen | CulpritSearchUnanswered | CulpritSearchSettled;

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
    : { kind: 'open', state: middleState };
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
const searchCulprits = (params: {
  changes: SearchedChange[];
  findAnswer: FindAnswer;
  // Together with what they need, they are accepted.
  known: Culprit[];
  // With every change before this index beside them, they are refused.
  beforeIndex: number;
}): CulpritSearch =>
{
  const standing = collectStandingIndexes(params.changes, params.known.map((culprit) => culprit.index));
  const candidates = listCandidateIndexes(standing, params.beforeIndex);
  const prefixStates = Array.from({ length: candidates.length + 1 }, (_, count) =>
  {
    return buildStandingState(params.changes, new Set([...standing, ...candidates.slice(0, count)]));
  });
  const turn = findTurn(prefixStates, params.findAnswer);

  if (turn.kind === 'open')
  {
    return turn;
  }

  const turningIndexes = candidates.slice(turn.goodAt, turn.badAt);
  const [index, ...furtherIndexes] = turningIndexes;
  const [firstKnown, ...furtherKnown] = params.known;

  if (index === undefined || furtherIndexes.length > 0)
  {
    return firstKnown === undefined
      ? { kind: 'unanswered', indexes: turningIndexes }
      : { kind: 'settled', culprits: [firstKnown, ...furtherKnown], openPartners: turningIndexes };
  }

  const culprit: Culprit = { index: index, badState: turn.badState };
  const culprits: [Culprit, ...Culprit[]] = firstKnown === undefined
    ? [culprit]
    : [firstKnown, ...furtherKnown, culprit];
  const culpritsStanding = collectStandingIndexes(params.changes, culprits.map((found) => found.index));
  const aloneState = buildStandingState(params.changes, culpritsStanding);

  switch (params.findAnswer(aloneState))
  {
    case null:
      return { kind: 'open', state: aloneState };
    case 'refused':
      return { kind: 'settled', culprits: culprits, openPartners: [] };
    case 'none':
      return { kind: 'settled', culprits: culprits, openPartners: listCandidateIndexes(culpritsStanding, index) };
    case 'accepted':
      return searchCulprits({ ...params, known: culprits, beforeIndex: index });
  }
};

// The states that differ from the refused one in the step of the culprit alone.
const searchCulpritStep = (params: {
  changes: SearchedChange[];
  findAnswer: FindAnswer;
  culprit: Culprit;
}): TurnSearch =>
{
  const { index, badState } = params.culprit;
  const stepStates = Array.from({ length: (params.changes[index]?.lastStep ?? 0) + 1 }, (_, step) =>
  {
    return badState.with(index, step);
  });

  return findTurn(stepStates, params.findAnswer);
};

const buildProveMove = (state: BisectState): BisectMove =>
{
  return { kind: 'prove', state: state };
};

const buildEndMove = (end: BisectEnd): BisectMove =>
{
  return { kind: 'end', end: end };
};

// Between a base that is accepted and a current state that is refused.
const findMoveBetween = (changes: SearchedChange[], findAnswer: FindAnswer): BisectMove =>
{
  const search = searchCulprits({
    changes: changes,
    findAnswer: findAnswer,
    known: [],
    beforeIndex: changes.length,
  });

  switch (search.kind)
  {
    case 'open':
      return buildProveMove(search.state);
    case 'unanswered':
      return buildEndMove({ kind: 'changes-unanswered', indexes: search.indexes });
    case 'settled':
    {
      const found: FoundChange[] = [];

      for (const culprit of search.culprits)
      {
        const turn = searchCulpritStep({ changes: changes, findAnswer: findAnswer, culprit: culprit });

        if (turn.kind === 'open')
        {
          return buildProveMove(turn.state);
        }

        found.push({ index: culprit.index, goodState: turn.goodState, badState: turn.badState });
      }

      const [firstFound, ...furtherFound] = found;

      if (firstFound === undefined)
      {
        throw new Error('The search settled without a change that turns the answer.');
      }

      return buildEndMove({
        kind: 'found',
        found: [firstFound, ...furtherFound],
        openPartners: search.openPartners,
      });
    }
  }
};

// Every change at its start.
export const buildBaseState = (changes: SearchedChange[]): BisectState =>
{
  return changes.map(() => 0);
};

// Every change at its last step.
export const buildCurrentState = (changes: SearchedChange[]): BisectState =>
{
  return changes.map((change) => change.lastStep);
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
      return buildProveMove(currentState);
    case 'accepted':
      return buildEndMove({ kind: 'current-accepted' });
    case 'none':
      return buildEndMove({ kind: 'current-unanswered' });
    case 'refused':
      break;
  }

  switch (findAnswer(baseState))
  {
    case null:
      return buildProveMove(baseState);
    case 'refused':
      return buildEndMove({ kind: 'base-refused' });
    case 'none':
      return buildEndMove({ kind: 'base-unanswered' });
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
