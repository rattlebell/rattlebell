import type { CheckAnswer, CheckProvenance, UnprovedGoal } from '@rattlebell/contract/checks';

import { checkResultDocumentSchema, unprovedGoalSchema } from '@rattlebell/contract/checks';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildResultDocument, proverOutputToCheckAnswer } from './check-answer.ts';
import { checkIdentity } from './checked-packages.fixtures.ts';

const provenance: CheckProvenance = {
  compilerIntegrity: buildSpecIntegrity('c'),
  buildIntegrity: buildSpecIntegrity('b'),
  proofKitIntegrity: buildSpecIntegrity('p'),
  proofSystem: { name: 'cargo-rattle', methodVersion: 1 },
  bellVersion: versionSchema.parse('0.9.0'),
};

const acceptedAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

const buildGoals = (count: number, message: string): UnprovedGoal[] =>
{
  return Array.from({ length: count }, (_, i) =>
  {
    return unprovedGoalSchema.parse({
      place: { path: 'src/lib.rt', line: i + 1, column: 1 },
      functionName: 'acme__parser::parse',
      message: message,
    });
  });
};

const buildGoalsAnswer = (goals: UnprovedGoal[], goalCount: number): CheckAnswer =>
{
  return { state: 'refused', cause: { kind: 'goals-unproved', goals: goals, goalCount: goalCount } };
};

describe('proverOutputToCheckAnswer', () =>
{
  it('takes an answer as it is', () =>
  {
    expect(proverOutputToCheckAnswer({ kind: 'answered', answer: acceptedAnswer }, 3600)).toEqual(acceptedAnswer);
  });

  it('names the timeout of the check', () =>
  {
    expect(proverOutputToCheckAnswer({ kind: 'timed-out' }, 3600)).toEqual({
      state: 'undecided',
      cause: { kind: 'timed-out', timeoutSeconds: 3600 },
    });
  });

  it('answers a failure with its reason', () =>
  {
    expect(proverOutputToCheckAnswer({ kind: 'failed', reason: 'the disk is full' }, 3600)).toEqual({
      state: 'undecided',
      cause: { kind: 'no-verdict', message: 'the disk is full' },
    });
  });
});

describe('buildResultDocument', () =>
{
  it.each<{ title: string; answer: CheckAnswer; }>([
    { title: 'accepted', answer: acceptedAnswer },
    { title: 'refused', answer: buildGoalsAnswer(buildGoals(100, 'a goal'), 130) },
    { title: 'undecided', answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } } },
    {
      title: 'uncheckable',
      answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['axioms'] } },
    },
  ])('writes an answer that is $title as it is, with the identity alone of what names the check', (testCase) =>
  {
    const document = buildResultDocument({
      identity: { ...checkIdentity, ...{ runId: 'run-7f3a' } },
      provenance: provenance,
      answer: testCase.answer,
    });

    expect(document).toEqual({
      formatVersion: 2,
      ...checkIdentity,
      provenance: provenance,
      answer: testCase.answer,
    });
  });

  it('lists as many goals as the bound of a result holds, and keeps their count', () =>
  {
    const goals = buildGoals(100, 'ä'.repeat(2000));
    const document = buildResultDocument({
      identity: checkIdentity,
      provenance: provenance,
      answer: buildGoalsAnswer(goals, 130),
    });
    const listed = document.answer.state === 'refused' && document.answer.cause.kind === 'goals-unproved'
      ? document.answer.cause.goals
      : [];
    const withOneMore = checkResultDocumentSchema.parse({
      ...document,
      answer: buildGoalsAnswer(goals.slice(0, listed.length + 1), 130),
    });

    expect(document.answer).toEqual(buildGoalsAnswer(goals.slice(0, listed.length), 130));
    expect(Buffer.byteLength(JSON.stringify(document))).toBeLessThanOrEqual(65_536);
    expect(Buffer.byteLength(JSON.stringify(withOneMore))).toBeGreaterThan(65_536);
  });

  it('still lists a goal whose every character takes six bytes', () =>
  {
    const goals = buildGoals(3, String.fromCodePoint(1).repeat(4096));
    const document = buildResultDocument({
      identity: checkIdentity,
      provenance: provenance,
      answer: buildGoalsAnswer(goals, 3),
    });

    expect(document.answer).toEqual(buildGoalsAnswer(goals.slice(0, 2), 3));
  });
});
