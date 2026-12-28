import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import type { KnownProof } from './known-proof.ts';

import { describe, expect, it } from 'vitest';

import { computeIntegrity } from '@rattlebell/archive/integrity';

import { buildSpecCrateAnswer, specAcceptedAnswer, specOpenGoal } from '../testing/proof-system.ts';
import { chooseKnownProof, knownProofSchema, listAcceptedNames } from './known-proof.ts';

const refusedAnswer: CheckAnswer = {
  state: 'refused',
  cause: { kind: 'goals-unproved', goals: [specOpenGoal], goalCount: 1 },
};
const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 60 } };

const buildDigest = (text: string): KnownProof['proofInputDigest'] =>
{
  return computeIntegrity(new TextEncoder().encode(text));
};

const buildCrates = (geometryAnswer: CheckAnswer, appAnswer: CheckAnswer): CrateAnswer[] =>
{
  return [buildSpecCrateAnswer('geometry', geometryAnswer), buildSpecCrateAnswer('app', appAnswer)];
};

const buildKnownProof = (changes: Partial<KnownProof>): KnownProof =>
{
  return {
    proofInputDigest: buildDigest('the sources'),
    provedBy: 'bell prove',
    packages: buildCrates(specAcceptedAnswer, specAcceptedAnswer),
    ...changes,
  };
};

type ChoiceCase = {
  title: string;
  recorded: Partial<KnownProof>;
  latest: Partial<KnownProof>;
  stays: 'recorded' | 'latest';
};

describe('knownProofSchema', () =>
{
  it('reads back what JSON holds of a known proof', () =>
  {
    const knownProof = buildKnownProof({ packages: buildCrates(specAcceptedAnswer, refusedAnswer) });

    expect(knownProofSchema.parse(JSON.parse(JSON.stringify(knownProof)))).toEqual(knownProof);
  });

  it.each([
    { title: 'a command that proves nothing', change: { provedBy: 'bell build' } },
    { title: 'answers of another form', change: { packages: [{ name: 'app', answer: 'accepted' }] } },
    { title: 'a digest of another form', change: { proofInputDigest: 'sha256-short' } },
  ])('refuses $title', ({ change }) =>
  {
    expect(knownProofSchema.safeParse({ ...buildKnownProof({}), ...change }).success).toBe(false);
  });
});

describe('listAcceptedNames', () =>
{
  it('names the packages a proof accepted', () =>
  {
    expect(listAcceptedNames(buildCrates(specAcceptedAnswer, refusedAnswer))).toEqual(['geometry']);
  });
});

describe('chooseKnownProof', () =>
{
  const allAccepted = buildCrates(specAcceptedAnswer, specAcceptedAnswer);

  it.each<ChoiceCase>([
    {
      title: 'takes the latest for other sources, also where it proved less',
      recorded: { packages: allAccepted, proofInputDigest: buildDigest('the sources before') },
      latest: { packages: buildCrates(timedOutAnswer, timedOutAnswer) },
      stays: 'latest',
    },
    {
      title: 'keeps the recorded one behind a run that ended early',
      recorded: { packages: allAccepted },
      latest: { packages: buildCrates(timedOutAnswer, timedOutAnswer), provedBy: 'bell check' },
      stays: 'recorded',
    },
    {
      title: 'takes the latest where it refuses what the recorded one accepted',
      recorded: { packages: allAccepted, provedBy: 'bell check' },
      latest: { packages: buildCrates(specAcceptedAnswer, refusedAnswer) },
      stays: 'latest',
    },
    {
      title: 'takes the latest where it accepts more',
      recorded: { packages: buildCrates(specAcceptedAnswer, timedOutAnswer), provedBy: 'bell check' },
      latest: { packages: allAccepted },
      stays: 'latest',
    },
    {
      title: 'keeps the one of bell check at a tie',
      recorded: { packages: allAccepted, provedBy: 'bell check' },
      latest: { packages: allAccepted },
      stays: 'recorded',
    },
    {
      title: 'takes the latest of bell check at a tie',
      recorded: { packages: allAccepted },
      latest: { packages: allAccepted, provedBy: 'bell check' },
      stays: 'latest',
    },
  ])('$title', (testCase) =>
  {
    const recorded = buildKnownProof(testCase.recorded);
    const latest = buildKnownProof(testCase.latest);

    expect(chooseKnownProof(recorded, latest)).toBe(testCase.stays === 'recorded' ? recorded : latest);
  });
});
