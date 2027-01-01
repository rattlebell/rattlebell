import { describe, expect, it } from 'vitest';

import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';
import type { BuildOutcome, ProofFinding, ProofFindings, ProofOutcome } from '@rattlebell/proof-system/proof-system';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';
import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import type { BatchJudgement, MutantBatch } from './mutant-batches.ts';
import type { Mutant } from './mutant.ts';

import { buildBatches, judgeBuild, judgeBuildError, judgeProof } from './mutant-batches.ts';
import { buildSpecMutant, specRootName } from './mutant.fixtures.ts';

const [a, b, c] = [buildSpecMutant('a', 1), buildSpecMutant('b', 2), buildSpecMutant('c', 3)];
const version = versionSchema.parse('1.0.0');
const otherName = packageNameSchema.parse('colors');

describe('buildBatches', () =>
{
  const sized = { hasSizeProof: true };

  it.each<{ title: string; mutants: [Mutant, Mutant]; isShared: boolean; }>([
    { title: 'two functions', mutants: [a, b], isShared: true },
    { title: 'one function', mutants: [a, buildSpecMutant('a', 9)], isShared: false },
    { title: 'names one goal could mean', mutants: [a, buildSpecMutant('a-b', 9)], isShared: false },
    { title: 'one range', mutants: [a, buildSpecMutant('b', 1)], isShared: false },
    {
      title: 'one range of two files',
      mutants: [a, buildSpecMutant('b', 1, { place: { path: 'src/b.rt', line: 1, column: 1 } })],
      isShared: true,
    },
    { title: 'a const fn', mutants: [a, buildSpecMutant('b', 9, { isConst: true })], isShared: false },
    {
      title: 'size proofs, each call kept',
      mutants: [buildSpecMutant('a', 1, sized), buildSpecMutant('b', 9, { ...sized, kind: 'condition' })],
      isShared: true,
    },
    ...(['comparison', 'arithmetic', 'statement', 'result'] as const).map((kind) =>
    {
      const other = buildSpecMutant('b', 9, { ...sized, kind: kind });

      return {
        title: `size proofs and a changed ${kind}`,
        mutants: [buildSpecMutant('a', 1, sized), other] satisfies [Mutant, Mutant],
        isShared: false,
      };
    }),
    { title: 'one size proof', mutants: [a, buildSpecMutant('b', 9, { ...sized, kind: 'result' })], isShared: true },
  ])('lets $title share a batch: $isShared', ({ mutants, isShared }) =>
  {
    expect(buildBatches(mutants)).toEqual(isShared ? [mutants] : mutants.map((mutant) => [mutant]));
  });

  it('can use an earlier batch when a different edit no longer overlaps', () =>
  {
    const overlaps = buildSpecMutant('b', 1);
    const again = buildSpecMutant('b', 3);

    expect(buildBatches([a, overlaps, b, again])).toEqual([[a, b], [overlaps], [again]]);
  });

  it('can use an earlier batch when an edit keeps every call', () =>
  {
    const first = buildSpecMutant('a', 1, sized);
    const dropsCall = buildSpecMutant('b', 2, { ...sized, kind: 'arithmetic' });
    const keepsCalls = buildSpecMutant('b', 3, sized);

    expect(buildBatches([first, dropsCall, keepsCalls])).toEqual([[first, keepsCalls], [dropsCall]]);
  });

  it('leaves const functions alone and separates every subject a proof could name', () =>
  {
    const fixed = buildSpecMutant('fixed', 1, { isConst: true });
    const one = buildSpecMutant('a-b', 12);
    const two = buildSpecMutant('a-c', 3);
    const next = buildSpecMutant('a-b', 4);
    const last = buildSpecMutant('a', 5);

    expect(buildBatches([fixed, one, a, two, next, b, last])).toEqual([[fixed], [one, two, b], [a], [next], [last]]);
  });

  it('puts a mutant into the first batch without a conflict', () =>
  {
    const a2 = buildSpecMutant('a', 9);

    expect(buildBatches([a, a2, b])).toEqual([[a, b], [a2]]);
  });
});

describe('judgeBuild', () =>
{
  const built: BuildOutcome = { kind: 'built', programs: [], functionCounts: null };
  const timedOut: BuildOutcome = { kind: 'timed-out', timeoutSeconds: 60 };
  const rejected: BuildOutcome = buildSpecSourcesRejected({
    crateName: specRootName,
    message: 'mismatched types',
  }).value;

  it('lets a batch that compiles go on to its proof', () =>
  {
    expect(judgeBuild({ batch: [a, b], outcome: built, isCutByRun: true })).toBeNull();
  });

  it.each([
    [rejected, { state: 'not-compiled', message: 'mismatched types' }],
    [timedOut, { state: 'undecided', message: 'the timeout of 60 seconds stopped the build' }],
  ])('settles one mutant and halves a larger batch', (outcome, settledAs) =>
  {
    expect(judgeBuild({ batch: [a], outcome: outcome, isCutByRun: false }))
      .toEqual({ settled: [{ mutant: a, outcome: settledAs }], open: [] });
    expect(judgeBuild({ batch: [a, b, c], outcome: outcome, isCutByRun: false }))
      .toEqual({ settled: [], open: [[a, b], [c]] });
  });

  it('leaves a batch open that the end of the run cut', () =>
  {
    expect(judgeBuild({ batch: [a], outcome: timedOut, isCutByRun: true })).toEqual({ settled: [], open: [[a]] });
  });
});

describe('judgeBuildError', () =>
{
  const error: BellError = { code: 'build-failed', message: 'internal error: no layout', fix: 'Report it.' };

  it('leaves one mutant undecided and halves a larger batch', () =>
  {
    expect(judgeBuildError([a], error)).toEqual({
      settled: [{ mutant: a, outcome: { state: 'undecided', message: 'internal error: no layout' } }],
      open: [],
    });
    expect(judgeBuildError([a, b, c], error)).toEqual({ settled: [], open: [[a, b], [c]] });
  });
});

const accepted: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};
const notReached: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };
const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };

const buildFinding = (proofName: string | null, fields: Partial<ProofFinding> = {}): ProofFinding =>
{
  const place = { path: 'src/lib.rt', line: 1, column: 1 };

  return {
    crateName: specRootName,
    message: `of ${proofName}`,
    place: place,
    proofName: proofName,
    isRefusal: true,
    ...fields,
  };
};

const judge = (
  batch: MutantBatch,
  answer: CheckAnswer,
  entries: ProofFinding[] = [],
  options: { isComplete?: boolean; isCutByRun?: boolean; } = {},
): BatchJudgement =>
{
  const findings: ProofFindings = { entries: entries, isComplete: options.isComplete ?? true };
  const outcome: ProofOutcome = {
    programs: [],
    crates: [
      { name: otherName, version: version, answer: accepted },
      { name: specRootName, version: version, answer: answer },
    ],
    findings: findings,
    proofInputDigest: null,
    takenCrates: [],
  };

  return judgeProof({
    batch: batch,
    outcome: outcome,
    proofSources: [{ path: 'proofs/Lib.antt', language: 'antt', content: Buffer.from('b-loop-i =\n  auto\n') }],
    rootName: specRootName,
    isCutByRun: options.isCutByRun ?? false,
  });
};

const listStates = (judgement: BatchJudgement): string[] =>
{
  return judgement.settled.map(({ mutant, outcome }) => `${mutant.mutatedFunction.proofName} ${outcome.state}`);
};

describe('judgeProof', () =>
{
  const unsure = { isRefusal: false };
  const proofError = buildFinding(null, { place: { path: 'proofs/Lib.antt', line: 2, column: 3 } });

  it.each<{ title: string; judgement: BatchJudgement; states: string[]; open: MutantBatch[]; }>([
    { title: 'accepts all', judgement: judge([a, b], accepted), states: ['a survived', 'b survived'], open: [] },
    {
      title: 'refuses one and leaves one undecided',
      judgement: judge([a, b, c], notReached, [
        buildFinding('a-x', unsure),
        buildFinding('a'),
        buildFinding('b', unsure),
      ]),
      states: ['a caught', 'b undecided'],
      open: [[c]],
    },
    {
      title: 'misses findings',
      judgement: judge([a, b], notReached, [buildFinding('a'), buildFinding('b', unsure)], { isComplete: false }),
      states: ['a caught'],
      open: [[b]],
    },
    {
      title: 'fails in a proof',
      judgement: judge([a, b], notReached, [proofError]),
      states: ['b caught'],
      open: [[a]],
    },
    {
      title: 'names a function of another crate',
      judgement: judge([a, b], notReached, [buildFinding('a', { crateName: otherName })]),
      states: [],
      open: [[a], [b]],
    },
    { title: 'times out', judgement: judge([a, b, c], timedOutAnswer), states: [], open: [[a, b], [c]] },
    {
      title: 'is cut by the end of the run',
      judgement: judge([a, b], timedOutAnswer, [], { isCutByRun: true }),
      states: [],
      open: [[a, b]],
    },
    {
      title: 'refuses within the time a run had left',
      judgement: judge([a], notReached, [buildFinding('a')], { isCutByRun: true }),
      states: ['a caught'],
      open: [],
    },
  ])('judges a run that $title', ({ judgement, states, open }) =>
  {
    expect(listStates(judgement)).toEqual(states);
    expect(judgement.open).toEqual(open);
  });

  it('settles one mutant by any refusal, else by what is known of the run', () =>
  {
    const strange = buildFinding('z', { crateName: otherName });

    expect(judge([a], notReached, [strange]).settled[0]?.outcome)
      .toEqual({ state: 'caught', message: 'of z', place: null });
    expect(judge([a], notReached, [{ ...strange, ...unsure }]).settled[0]?.outcome)
      .toEqual({ state: 'undecided', message: 'of z' });
    expect(judge([a], timedOutAnswer).settled[0]?.outcome)
      .toEqual({ state: 'undecided', message: 'undecided, since the timeout of 60 seconds stopped the proof' });
  });

  it('settles something or answers smaller batches alone, whatever the run finds', () =>
  {
    const mutants = ['a', 'b', 'c', 'd', 'e'].map((name, index) => buildSpecMutant(name, index));
    const names = [...mutants.map((mutant) => mutant.mutatedFunction.proofName), 'z', null];

    for (let seed = 0; seed < 2000; seed += 1)
    {
      const [firstMutant = a, ...otherMutants] = mutants.slice(seed % mutants.length);
      const batch: MutantBatch = [firstMutant, ...otherMutants];
      const entries = names
        .filter((_, index) => (seed >> index) % 2 === 1)
        .map((name, index) => buildFinding(name, { isRefusal: (seed >> (index + 3)) % 2 === 0 }));
      const answer = [accepted, notReached, timedOutAnswer][seed % 3] ?? accepted;
      const judgement = judge(batch, answer, entries, { isComplete: seed % 7 < 4 });
      const mutantsAfter = [...judgement.settled.map((settled) => settled.mutant), ...judgement.open.flat()];

      expect(mutantsAfter.toSorted((left, right) => left.range.startByte - right.range.startByte)).toEqual(batch);
      expect(judgement.open.every((openBatch) => openBatch.length < batch.length)).toBe(true);
    }
  });
});
