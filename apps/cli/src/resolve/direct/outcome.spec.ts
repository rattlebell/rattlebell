import { describe, expect, it } from 'vitest';

import type { WorkspaceCrate } from '../workspace-plan.ts';
import type { DirectStepEnd, LocalCheckPackage } from './outcome.ts';
import type { DirectStep } from './plan.ts';

import { checkCommandResultSchema } from '@rattlebell/contract/command-json';
import { packageNameSchema } from '@rattlebell/contract/names';

import { buildSpecWorkspaceCrate } from '../workspace-plan.fixtures.ts';
import { getLocalCheckExitStatus, toLocalCheckPackages } from './outcome.ts';

const refusalText = `error: \`area\` has goals that its tactic doesn't prove
 --> geometry/src/lib.rt:3:1
  |
3 | pub fn area() -> u8
  | ^
    goal returns, line 4 : ⟦result ≡ 2⟧ where result = 1

found 1 error
`;

const succeeded: DirectStepEnd = { kind: 'succeeded' };

const buildSpecCrate = (name: string, dependencyNames: string[]): WorkspaceCrate =>
{
  return buildSpecWorkspaceCrate({ name: name, dependencyNames: dependencyNames });
};

const buildSpecStep = (crateName: string, mnemonic: string): DirectStep =>
{
  return {
    id: `${crateName}.${mnemonic}`,
    crateName: crateName,
    mnemonic: mnemonic,
    arguments: [],
    outputPaths: [],
    cacheFolderPath: null,
    neededStepIds: [],
    reservedMegabytes: 1,
  };
};

const buildSpecFailure = (values: Partial<Extract<DirectStepEnd, { kind: 'failed'; }>>): DirectStepEnd =>
{
  return {
    kind: 'failed',
    outcome: { kind: 'exited', exitCode: 1 },
    stderrText: refusalText,
    missingOutputPath: null,
    ...values,
  };
};

// The results of geometry and of app, which depends on it, with the ends of the two steps of each.
const readSpecResults = (params: {
  geometry: [DirectStepEnd, DirectStepEnd];
  app: [DirectStepEnd, DirectStepEnd];
  doubts?: Record<string, string>;
}): LocalCheckPackage[] =>
{
  const mnemonics = ['RattleTheorem', 'RattleTyping'];

  return toLocalCheckPackages({
    crates: [buildSpecCrate('geometry', []), buildSpecCrate('app', ['geometry'])],
    steps: ['geometry', 'app'].flatMap((name) => mnemonics.map((mnemonic) => buildSpecStep(name, mnemonic))),
    ends: new Map([
      ['geometry.RattleTheorem', params.geometry[0]],
      ['geometry.RattleTyping', params.geometry[1]],
      ['app.RattleTheorem', params.app[0]],
      ['app.RattleTyping', params.app[1]],
    ]),
    doubts: new Map(Object.entries(params.doubts ?? {}).map(([name, doubt]) => [packageNameSchema.parse(name), doubt])),
  });
};

describe('toLocalCheckPackages', () =>
{
  it('passes a crate whose every step succeeded, in a state no reader of a check takes for accepted', () =>
  {
    const results = readSpecResults({ geometry: [succeeded, succeeded], app: [succeeded, succeeded] });

    expect(results.map((result) => result.state)).toEqual(['passed-locally', 'passed-locally']);
    expect(getLocalCheckExitStatus(results)).toBe(0);
    expect(checkCommandResultSchema.safeParse({ localCheck: { packages: results } }).success).toBe(false);
    expect(checkCommandResultSchema.safeParse({ packages: results }).success).toBe(false);
  });

  it('refuses with the goal the prover printed, and the crate above for its dependency', () =>
  {
    const skipped: DirectStepEnd = { kind: 'skipped' };
    const results = readSpecResults({ geometry: [buildSpecFailure({}), skipped], app: [skipped, skipped] });

    expect(results).toEqual([
      {
        name: 'geometry',
        version: '1.0.0',
        state: 'refused-locally',
        refusal: {
          kind: 'goal-failed',
          step: 'theorem',
          goal: 'returns, line 4 : ⟦result ≡ 2⟧ where result = 1',
          place: { path: 'src/lib.rt', line: 3, column: 1 },
        },
        goals: [
          {
            goal: 'returns, line 4 : ⟦result ≡ 2⟧ where result = 1',
            place: { path: 'src/lib.rt', line: 3, column: 1 },
          },
        ],
      },
      {
        name: 'app',
        version: '1.0.0',
        state: 'refused-locally',
        refusal: { kind: 'dependency-refused', name: 'geometry', version: '1.0.0' },
      },
    ]);
    expect(getLocalCheckExitStatus(results)).toBe(2);
  });

  // A case is any end but the success of every step, and none of these is a refusal the prover wrote.
  it.each<{ title: string; ends: [DirectStepEnd, DirectStepEnd]; cause: object; }>([
    {
      title: 'a signal ended a step, whatever it had printed',
      ends: [buildSpecFailure({ outcome: { kind: 'killed', signal: 'SIGKILL' } }), { kind: 'skipped' }],
      cause: { kind: 'step-failed', mnemonic: 'RattleTheorem' },
    },
    {
      title: 'a step exited with 0 and left an output out',
      ends: [
        succeeded,
        buildSpecFailure({ outcome: { kind: 'exited', exitCode: 0 }, stderrText: '', missingOutputPath: '/out/a' }),
      ],
      cause: { kind: 'step-failed', diagnostic: 'The step exited with 0 and left no /out/a.' },
    },
    {
      title: 'the prover printed no goal',
      ends: [buildSpecFailure({ stderrText: 'no space left on device\n' }), { kind: 'skipped' }],
      cause: { kind: 'refusal-unread', step: 'theorem' },
    },
    {
      title: 'the timeout stopped a step',
      ends: [succeeded, { kind: 'stopped', by: 'timeout' }],
      cause: { kind: 'timed-out' },
    },
    {
      title: 'an interrupt stopped a step',
      ends: [succeeded, { kind: 'stopped', by: 'interrupt' }],
      cause: { kind: 'interrupted' },
    },
  ])('leaves a crate and the one above it undecided when $title', ({ ends, cause }) =>
  {
    const results = readSpecResults({ geometry: ends, app: [{ kind: 'skipped' }, { kind: 'skipped' }] });

    expect(results[0]).toMatchObject({ state: 'undecided', cause: cause });
    expect(results[1]).toMatchObject({
      state: 'undecided',
      cause: { kind: 'dependency-undecided', names: ['geometry'] },
    });
    expect(getLocalCheckExitStatus(results)).toBe(3);
  });

  it('leaves a crate with a doubt undecided, though all its steps succeeded', () =>
  {
    const results = readSpecResults({
      geometry: [succeeded, succeeded],
      app: [succeeded, succeeded],
      doubts: { geometry: 'its name is odd' },
    });

    expect(results.map((result) => result.state)).toEqual(['undecided', 'undecided']);
  });

  it('passes no crate that has no step', () =>
  {
    const results = toLocalCheckPackages({
      crates: [buildSpecCrate('geometry', [])],
      steps: [],
      ends: new Map(),
      doubts: new Map(),
    });

    expect(results[0]?.state).toBe('undecided');
  });
});
