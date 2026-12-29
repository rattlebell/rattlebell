import { describe, expect, it } from 'vitest';

import type { AnsweredState, BisectEnd, BisectState, SearchedChange, StateAnswer } from './search.ts';

import { countProofsAtMost, findNextMove, findStateEndpoint } from './search.ts';

// A change and the first step of it that is at fault.
type Fault = {
  index: number;
  step: number;
};

type SearchRun = {
  end: BisectEnd;
  asked: BisectState[];
};

type AnswerState = (state: BisectState) => StateAnswer;

const buildChanges = (lastSteps: number[]): SearchedChange[] =>
{
  return lastSteps.map((lastStep) => ({ lastStep: lastStep, needs: [] }));
};

const listNumbers = (first: number, last: number): number[] =>
{
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
};

const listFaults = (changes: SearchedChange[]): Fault[] =>
{
  return changes.flatMap((change, i) => listNumbers(1, change.lastStep).map((step) => ({ index: i, step: step })));
};

const listStates = (changes: SearchedChange[]): BisectState[] =>
{
  return changes.reduce<BisectState[]>((states, change) =>
  {
    return states.flatMap((state) => listNumbers(0, change.lastStep).map((step) => [...state, step]));
  }, [[]]);
};

// Refused where every one of the faults stands, so several of them fail only together.
const buildAnswerer = (faults: Fault[], unanswered: BisectState[] = []): AnswerState =>
{
  const unansweredTexts = new Set(unanswered.map(String));

  return (state) =>
  {
    if (unansweredTexts.has(String(state)))
    {
      return 'none';
    }

    return faults.every((fault) => (state[fault.index] ?? 0) >= fault.step) ? 'refused' : 'accepted';
  };
};

const runSearch = (changes: SearchedChange[], answerState: AnswerState): SearchRun =>
{
  const answered: AnsweredState[] = [];
  const askedTexts = new Set<string>();

  for (;;)
  {
    const move = findNextMove(changes, answered);

    if (move.kind !== 'prove')
    {
      return { end: move, asked: answered.map((entry) => entry.state) };
    }

    if (askedTexts.has(String(move.state)))
    {
      throw new Error(`The search asked twice for the state ${String(move.state)}.`);
    }

    askedTexts.add(String(move.state));
    answered.push({ state: move.state, answer: answerState(move.state) });
  }
};

// By index, each found change with the steps of its last good and its first bad state.
const listFoundSteps = (end: BisectEnd): { index: number; goodStep: number; badStep: number; }[] =>
{
  if (end.kind !== 'found')
  {
    throw new Error(`Expected a found change, and the search ended with ${end.kind}.`);
  }

  return end.found
    .map(({ index, goodState, badState }) =>
    {
      return { index: index, goodStep: goodState[index] ?? -1, badStep: badState[index] ?? -1 };
    })
    .toSorted((left, right) => left.index - right.index);
};

const toFoundSteps = (faults: Fault[]): ReturnType<typeof listFoundSteps> =>
{
  return faults.map(({ index, step }) => ({ index: index, goodStep: step - 1, badStep: step }));
};

// Whether the end leaves out no change at fault and names none that is not.
const isTruthfulEnd = (end: BisectEnd, faults: Fault[]): boolean =>
{
  switch (end.kind)
  {
    case 'current-unanswered':
    case 'earlier-unanswered':
      return true;
    case 'changes-unanswered':
      return faults.some((fault) => end.indexes.includes(fault.index));
    case 'found':
    {
      const steps = listFoundSteps(end);
      const isEachAtFault = steps.every((found) =>
      {
        const fault = faults.find((candidate) => candidate.index === found.index);

        return fault !== undefined && found.goodStep < fault.step && fault.step <= found.badStep;
      });

      return isEachAtFault && (steps.length === faults.length || end.openPartners.length > 0);
    }
    case 'nothing-broken':
    case 'base-refused':
      return false;
  }
};

describe('findNextMove', () =>
{
  it.each(listNumbers(1, 8))('finds the one change at fault and its step among %i, within the bound', (count) =>
  {
    for (const lastStep of listNumbers(1, 5))
    {
      const mixedSteps = listNumbers(1, count).map((place) => ((place * lastStep) % 5) + 1);

      for (const changes of [buildChanges(Array.from({ length: count }, () => lastStep)), buildChanges(mixedSteps)])
      {
        for (const fault of listFaults(changes))
        {
          const { end, asked } = runSearch(changes, buildAnswerer([fault]));

          expect(listFoundSteps(end)).toEqual(toFoundSteps([fault]));
          expect(end).toMatchObject({ openPartners: [] });
          expect(asked.length).toBeLessThanOrEqual(countProofsAtMost(changes));
        }
      }
    }
  });

  it.each(listNumbers(2, 8))('finds every two changes among %i that fail only together', (count) =>
  {
    const changes = buildChanges(listNumbers(1, count).map((place) => (place % 3) + 1));

    for (const first of listFaults(changes))
    {
      for (const second of listFaults(changes).filter((fault) => fault.index > first.index))
      {
        const { end } = runSearch(changes, buildAnswerer([first, second]));

        expect(listFoundSteps(end)).toEqual(toFoundSteps([first, second]));
        expect(end).toMatchObject({ openPartners: [] });
      }
    }
  });

  it.each(listNumbers(3, 8))('finds every three changes among %i that fail only together', (count) =>
  {
    const changes = buildChanges(Array.from({ length: count }, () => 2));
    const faults = listFaults(changes);

    for (const first of faults)
    {
      for (const second of faults.filter((fault) => fault.index > first.index))
      {
        for (const third of faults.filter((fault) => fault.index > second.index))
        {
          const { end } = runSearch(changes, buildAnswerer([first, second, third]));

          expect(listFoundSteps(end)).toEqual(toFoundSteps([first, second, third]));
          expect(end).toMatchObject({ openPartners: [] });
        }
      }
    }
  });

  it('names no wrong change, whichever two states have no answer', () =>
  {
    const changes = buildChanges([2, 1, 2, 1]);
    const states = listStates(changes);
    const faults = listFaults(changes);
    const faultSets = [
      ...faults.map((fault) => [fault]),
      ...faults.flatMap((first) => faults.filter(({ index }) => index > first.index).map((second) => [first, second])),
    ];

    for (const faultSet of faultSets)
    {
      for (const [i, first] of states.entries())
      {
        for (const second of states.slice(i))
        {
          const { end } = runSearch(changes, buildAnswerer(faultSet, [first, second]));

          expect(isTruthfulEnd(end, faultSet)).toBe(true);
        }
      }
    }
  });

  it('proves the current state first and the base after it', () =>
  {
    const { asked } = runSearch(buildChanges([3, 1]), buildAnswerer([{ index: 0, step: 1 }]));

    expect(asked.slice(0, 2)).toEqual([[3, 1], [0, 0]]);
  });

  it.each<{ title: string; answers: Record<string, StateAnswer>; end: BisectEnd; }>([
    { title: 'the current state is accepted', answers: { '1,1': 'accepted' }, end: { kind: 'nothing-broken' } },
    { title: 'the current state has no answer', answers: { '1,1': 'none' }, end: { kind: 'current-unanswered' } },
    {
      title: 'the base is refused too',
      answers: { '1,1': 'refused', '0,0': 'refused' },
      end: { kind: 'base-refused' },
    },
    {
      title: 'the base has no answer',
      answers: { '1,1': 'refused', '0,0': 'none' },
      end: { kind: 'earlier-unanswered' },
    },
    {
      title: 'the only state between has no answer',
      answers: { '1,1': 'refused', '0,0': 'accepted', '1,0': 'none' },
      end: { kind: 'changes-unanswered', indexes: [0, 1] },
    },
  ])('ends where $title', ({ answers, end }) =>
  {
    const run = runSearch(buildChanges([1, 1]), (state) =>
    {
      const answer = answers[String(state)];

      if (answer === undefined)
      {
        throw new Error(`The search asked for the state ${String(state)}, which the case does not expect.`);
      }

      return answer;
    });

    expect(run.end).toEqual(end);
    expect(run.asked).toHaveLength(Object.keys(answers).length);
  });

  it.each<{ answer: StateAnswer; end: BisectEnd; }>([
    { answer: 'accepted', end: { kind: 'nothing-broken' } },
    { answer: 'none', end: { kind: 'current-unanswered' } },
    { answer: 'refused', end: { kind: 'base-refused' } },
  ])('proves one state where nothing moved, and ends with $end.kind', ({ answer, end }) =>
  {
    expect(runSearch([], () => answer)).toEqual({ end: end, asked: [[]] });
  });

  it('steps over a prefix without an answer', () =>
  {
    const changes = buildChanges([1, 1, 1, 1]);
    const { end } = runSearch(changes, buildAnswerer([{ index: 0, step: 1 }], [[1, 1, 0, 0]]));

    expect(listFoundSteps(end)).toEqual([{ index: 0, goodStep: 0, badStep: 1 }]);
  });

  it('steps over a version without an answer, which can be the first bad one', () =>
  {
    const { end } = runSearch(buildChanges([4]), buildAnswerer([{ index: 0, step: 2 }], [[2]]));

    expect(listFoundSteps(end)).toEqual([{ index: 0, goodStep: 1, badStep: 3 }]);
  });

  it('names the changes before the found one as open where it has no answer alone', () =>
  {
    const changes = buildChanges([1, 1, 1, 1]);
    const { end } = runSearch(changes, buildAnswerer([{ index: 2, step: 1 }], [[0, 0, 1, 0]]));

    expect(listFoundSteps(end)).toEqual([{ index: 2, goodStep: 0, badStep: 1 }]);
    expect(end).toMatchObject({ openPartners: [0, 1] });
  });

  it('keeps what a round found where a later one ends between states without an answer', () =>
  {
    const changes = buildChanges([1, 1, 2]);
    const faults: Fault[] = [{ index: 0, step: 1 }, { index: 2, step: 2 }];
    const { end } = runSearch(changes, buildAnswerer(faults, [[1, 0, 2]]));

    expect(listFoundSteps(end)).toEqual([{ index: 2, goodStep: 1, badStep: 2 }]);
    expect(end).toMatchObject({ openPartners: [0, 1] });
  });

  // The third needs the first, the fourth the first and the third, the fifth nothing.
  const needingChanges: SearchedChange[] = [
    { lastStep: 2, needs: [] },
    { lastStep: 1, needs: [] },
    { lastStep: 2, needs: [0] },
    { lastStep: 2, needs: [0, 2] },
    { lastStep: 1, needs: [] },
  ];

  it('asks for no state in which a change stands without what it needs', () =>
  {
    const faults = listFaults(needingChanges);

    for (const first of faults)
    {
      for (const second of faults.filter((fault) => fault.index >= first.index))
      {
        const { end, asked } = runSearch(needingChanges, buildAnswerer([first, second]));
        const lonelyStates = asked.filter((state) =>
        {
          return needingChanges.some((change, i) =>
          {
            return (state[i] ?? 0) > 0 && change.needs.some((need) => state[need] !== needingChanges[need]?.lastStep);
          });
        });

        expect(lonelyStates).toEqual([]);
        expect(end.kind).toBe('found');
      }
    }
  });

  it('finds a change that fails with what it needs as one at fault by itself', () =>
  {
    const faults: Fault[] = [{ index: 0, step: 2 }, { index: 2, step: 1 }];
    const { end } = runSearch(needingChanges, buildAnswerer(faults));

    expect(listFoundSteps(end)).toEqual([{ index: 2, goodStep: 0, badStep: 1 }]);
    expect(end).toMatchObject({ openPartners: [] });
  });

  it('finds a partner beside what the found change needs', () =>
  {
    const faults: Fault[] = [{ index: 1, step: 1 }, { index: 3, step: 2 }];
    const { end } = runSearch(needingChanges, buildAnswerer(faults));

    expect(listFoundSteps(end)).toEqual(toFoundSteps(faults));
  });
});

describe('findStateEndpoint', () =>
{
  it.each<{ title: string; lastSteps: number[]; state: BisectState; end: string | null; }>([
    { title: 'the current state', lastSteps: [2, 1], state: [2, 1], end: 'current' },
    { title: 'the base state', lastSteps: [2, 1], state: [0, 0], end: 'base' },
    { title: 'a state between', lastSteps: [2, 1], state: [2, 0], end: null },
    { title: 'the one state where nothing moved', lastSteps: [], state: [], end: 'current' },
  ])('reads $title', ({ lastSteps, state, end }) =>
  {
    expect(findStateEndpoint(buildChanges(lastSteps), state)).toBe(end);
  });
});

describe('countProofsAtMost', () =>
{
  it.each([
    { title: 'nothing', lastSteps: [], count: 1 },
    { title: 'one change without a version between', lastSteps: [1], count: 2 },
    { title: 'one change with three versions between', lastSteps: [4], count: 4 },
    {
      title: 'ten changes, one of them with four versions between',
      lastSteps: [1, 1, 1, 1, 5, 1, 1, 1, 1, 1],
      count: 10,
    },
  ])('counts $count for $title', ({ lastSteps, count }) =>
  {
    expect(countProofsAtMost(buildChanges(lastSteps))).toBe(count);
  });
});
