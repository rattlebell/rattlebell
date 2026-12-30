import type { DetailedAnswer, OpenGoal, ProveCommandResult } from '@rattlebell/contract/proof-command';

import { versionIdentitySchema } from '@rattlebell/contract/version-identity';
import { describe, expect, it } from 'vitest';

import { describeProof } from './project-proof.ts';

const dependency = versionIdentitySchema.parse({ name: 'acme__geometry', version: '1.0.0' });
const app = versionIdentitySchema.parse({ name: 'acme__app', version: '0.1.0' });
const accepted: DetailedAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};
const place = { path: 'src/lib.rt', line: 42, column: 7 };
const goal: OpenGoal = { place: place, functionName: 'width', message: 'returns : ⟦0 < result⟧' };
const open: DetailedAnswer = {
  state: 'refused',
  cause: { kind: 'goals-unproved', goals: [goal], goalCount: 1 },
};
const sourceRejected: DetailedAnswer = {
  state: 'refused',
  cause: { kind: 'source-rejected', message: 'no main', place: place },
};

const report = (answer: DetailedAnswer, other: DetailedAnswer = accepted): ProveCommandResult =>
{
  return { packages: [{ ...dependency, answer: other }, { ...app, answer: answer }] };
};

describe('describeProof', () =>
{
  it('marks each project goal at the place the tool gave, including those of an internal crate', () =>
  {
    const internal = { ...place, path: 'crates/codec/src/lib.rt' };
    const goals = [goal, { ...goal, place: internal, functionName: 'size' }];

    expect(describeProof(report({ state: 'refused', cause: { kind: 'goals-unproved', goals: goals, goalCount: 2 } })))
      .toEqual([
        { code: 'open-goal', isError: true, place: place, message: `Open goal in width\n${goal.message}` },
        { code: 'open-goal', isError: true, place: internal, message: `Open goal in size\n${goal.message}` },
      ]);
  });

  it('shows why a proof attempt stopped without calling its possible values a counterexample', () =>
  {
    const detailed = {
      ...goal,
      brokenBy: { values: [{ name: 'n', value: '0' }], caveat: 'Only whole numbers.' },
      facts: [{ name: 'requires', text: 'first' }, { name: 'requires', text: 'second' }],
      pastes: [{
        purpose: 'answer' as const,
        destination: { kind: 'folder' as const, path: 'proofs' },
        text: 'a proof',
      }],
    };
    const findings = describeProof(report({
      state: 'refused',
      cause: { kind: 'goals-unproved', goals: [detailed], goalCount: 1 },
    }));

    expect(findings[0]?.message).toBe(
      `Open goal in width\n${goal.message}\nThe proof cannot rule out n = 0. Only whole numbers.\nKnown facts include requires.`,
    );
  });

  it('keeps a dependency off the project file even when both use the same path', () =>
  {
    const problems = describeProof(report(sourceRejected, open));

    expect(problems).toContainEqual({ code: 'source-rejected', isError: true, message: 'no main', place: place });
    const dependencyGoal = problems.find((problem) => problem.code === 'open-goal');

    expect(dependencyGoal?.place).toBeNull();
    expect(dependencyGoal?.message).toContain('@acme/geometry 1.0.0 src/lib.rt:42:7');
  });

  it('keeps a package error or a place outside the project in the output channel', () =>
  {
    for (const where of [null, { ...place, path: '../other/lib.rt' }, { ...place, path: '/tmp/lib.rt' }])
    {
      const problems = describeProof(report({
        state: 'refused',
        cause: { kind: 'source-rejected', message: '\u202Ean error', place: where },
      }));

      expect(problems).toHaveLength(1);
      expect(problems[0]?.place).toBeNull();
      expect(problems[0]?.message).toContain('@acme/app 0.1.0');
      expect(problems[0]?.message).toContain('an error');
      expect(problems[0]?.message).not.toContain('\u202E');
    }
  });

  it('distinguishes unlisted goals from the errors the compiler left out', () =>
  {
    const result = report({
      state: 'refused',
      cause: { kind: 'goals-unproved', goals: [goal], goalCount: 4 },
    });
    const problems = describeProof({ ...result, truncatedErrors: { found: 120, listed: 100 } });

    expect(problems.filter((problem) => problem.place !== null)).toHaveLength(1);
    expect(problems.map((problem) => problem.message)).toContainEqual(expect.stringContaining('1 of 4 open goals'));
    expect(problems.map((problem) => problem.message)).toContainEqual(expect.stringContaining('100 of 120 errors'));
    expect(describeProof({ ...result, truncatedErrors: { found: 120, listed: null } }).at(-1)?.message)
      .toContain('only some of 120 errors');
  });

  it('mentions assumptions even for an accepted package', () =>
  {
    expect(describeProof(report(accepted))).toEqual([]);
    const trusting: DetailedAnswer = {
      state: 'accepted',
      cause: { kind: 'proved', assumed: { functionNames: ['fetch'], isComplete: true } },
    };
    expect(describeProof(report(accepted, trusting))[0]?.message).toContain('fetch');
    expect(
      describeProof(report({
        state: 'accepted',
        cause: { kind: 'proved', assumed: { functionNames: [], isComplete: false } },
      }))[0]?.message,
    ).toContain('trust');
  });

  it.each<{ answer: DetailedAnswer; text: string; }>([
    { answer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 30 } }, text: '30 seconds' },
    { answer: { state: 'undecided', cause: { kind: 'no-verdict', message: 'out of memory' } }, text: 'out of memory' },
    { answer: { state: 'undecided', cause: { kind: 'not-reached' } }, text: 'did not reach' },
    { answer: { state: 'uncheckable', cause: { kind: 'foreign-call', functionNames: ['put'] } }, text: 'put' },
    { answer: { state: 'uncheckable', cause: { kind: 'setting-unsupported', settings: ['axiom'] } }, text: 'axiom' },
    { answer: { state: 'refused', cause: { kind: 'dependency-refused', ...dependency } }, text: '@acme/geometry' },
    {
      answer: { state: 'uncheckable', cause: { kind: 'dependency-uncheckable', ...dependency } },
      text: '@acme/geometry',
    },
  ])('reports $text without inventing a source', ({ answer, text }) =>
  {
    const problems = describeProof(report(answer));
    expect(problems).toHaveLength(1);
    expect(problems[0]?.place).toBeNull();
    expect(problems[0]?.message).toContain(text);
  });
});
