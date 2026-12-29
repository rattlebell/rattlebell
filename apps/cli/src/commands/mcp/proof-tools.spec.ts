import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { CrateAnswer, DetailedAnswer } from '@rattlebell/proof-system/proof-system';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecProofSystem } from '../../testing/proof-system.ts';
import type { Answer } from './answer.ts';

import {
  buildSpecCrateAnswer,
  buildSpecGoalsAnswer,
  createSpecProofSystem,
  specAcceptedAnswer,
  specDetailedGoal,
  specOpenGoal,
  specTrustingAnswer,
} from '../../testing/proof-system.ts';
import { createSpecInstalledCheckout, runSpecTool } from '../../testing/tool-answers.ts';
import { checkTool, proveTool } from './proof-tools.ts';

const rejectedAnswer: CheckAnswer = {
  state: 'refused',
  cause: { kind: 'source-rejected', message: 'expected `;`', place: specOpenGoal.place },
};

const createAnsweringProofSystem = (geometry: DetailedAnswer, app: DetailedAnswer): SpecProofSystem =>
{
  const crates: CrateAnswer<DetailedAnswer>[] = [
    buildSpecCrateAnswer('geometry', specAcceptedAnswer),
    buildSpecCrateAnswer('shapes', specTrustingAnswer),
    buildSpecCrateAnswer('app', specAcceptedAnswer),
  ].map((crate) =>
  {
    switch (crate.name)
    {
      case 'geometry':
        return { ...crate, answer: geometry };
      case 'app':
        return { ...crate, answer: app };
      default:
        return crate;
    }
  });

  return createSpecProofSystem({
    proveProjectInDetail: () => Promise.resolve({ success: true, value: { crates: crates } }),
  });
};

const runProve = async (proofSystem: SpecProofSystem, input: Record<string, unknown> = {}): Promise<Answer> =>
{
  const { machine } = await createSpecInstalledCheckout(proofSystem);

  return runSpecTool({ tool: proveTool, input: input, context: machine.buildContext({ isOffline: false }) });
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('prove', () =>
{
  it('answers the open goals first, each text of the prover below untrusted', async () =>
  {
    const answer = await runProve(
      createAnsweringProofSystem(rejectedAnswer, buildSpecGoalsAnswer([specDetailedGoal])),
    );
    const { place, functionName, ...foreignFields } = specDetailedGoal;

    expect(answer).toEqual({
      isError: false,
      document: {
        result: {
          isEveryPackageAccepted: false,
          openGoalCount: 1,
          unlistedGoalCount: 0,
          functionAnswer: null,
          answers: [
            {
              name: 'app',
              version: '1.0.0',
              state: 'refused',
              cause: 'goals-unproved',
              place: place,
              functionName: functionName,
              untrusted: foreignFields,
            },
            {
              name: 'geometry',
              version: '1.0.0',
              state: 'refused',
              cause: 'source-rejected',
              place: specOpenGoal.place,
              untrusted: { message: 'expected `;`' },
            },
            {
              name: 'shapes',
              version: '1.0.0',
              state: 'accepted',
              cause: 'proved',
              assumed: { functionNames: ['clock::now'], isComplete: true },
            },
          ],
        },
        leftOut: [],
      },
    });
  });

  it.each([
    {
      state: 'goals-open',
      name: 'scale',
      geometry: specAcceptedAnswer,
      app: buildSpecGoalsAnswer([specOpenGoal, specDetailedGoal]),
      entryNames: ['app'],
    },
    { state: 'nothing-open', name: 'scale', geometry: specAcceptedAnswer, app: specAcceptedAnswer, entryNames: [] },
    {
      state: 'no-goal-of-this-name',
      name: 'scael',
      geometry: specAcceptedAnswer,
      app: buildSpecGoalsAnswer([specOpenGoal]),
      entryNames: [],
    },
    {
      state: 'not-known',
      name: 'scale',
      geometry: rejectedAnswer,
      app: buildSpecGoalsAnswer([specDetailedGoal]),
      entryNames: ['geometry'],
    },
  ])('says $state of a function', async ({ state, name, geometry, app, entryNames }) =>
  {
    const answer = await runProve(createAnsweringProofSystem(geometry, app), { function: name });

    expect(answer.document).toMatchObject({
      result: {
        functionAnswer: { state: state },
        answers: entryNames.map((entryName) => ({ name: entryName })),
      },
      leftOut: [],
    });
  });

  it('refuses a path of get_contracts before anything runs, with the form of the name', async () =>
  {
    const proofSystem = createAnsweringProofSystem(specAcceptedAnswer, specAcceptedAnswer);
    const answer = await runProve(proofSystem, { function: 'geometry::Point::scale' });

    expect(answer).toMatchObject({
      isError: true,
      document: {
        error: {
          code: 'invalid-request',
          fix: expect.stringContaining('`Point-scale` for `geometry::Point::scale`') as unknown,
        },
      },
    });
    expect(proofSystem.proofRuns).toEqual([]);
  });
});

describe('check', () =>
{
  const runCheck = async (input: Record<string, unknown>): Promise<{ answer: Answer; proofSystem: SpecProofSystem; }> =>
  {
    const proofSystem = createSpecProofSystem({
      proveProject: (run) =>
      {
        return Promise.resolve({
          success: true,
          value: {
            crates: run.project.crates.map((crate) =>
            {
              return buildSpecCrateAnswer(
                crate.name,
                crate.name === 'app'
                  ? { state: 'refused', cause: { kind: 'goals-unproved', goals: [specOpenGoal], goalCount: 1 } }
                  : specAcceptedAnswer,
              );
            }),
          },
        });
      },
    });
    const { machine } = await createSpecInstalledCheckout(proofSystem);
    const context = machine.buildContext({ isOffline: false });

    return { answer: await runSpecTool({ tool: checkTool, input: input, context: context }), proofSystem: proofSystem };
  };

  it('answers a refused project as a result, the goals of the project first', async () =>
  {
    const { answer, proofSystem } = await runCheck({});

    expect(answer).toMatchObject({
      isError: false,
      document: {
        result: {
          isEveryPackageAccepted: false,
          openGoalCount: 1,
          compiler: { distribution: 'rattle-foundation' },
          answers: [
            { name: 'app', functionName: 'scale', untrusted: { message: specOpenGoal.message } },
            { name: 'geometry', state: 'accepted' },
            { name: 'shapes', state: 'accepted' },
          ],
        },
        leftOut: [],
      },
    });
    expect(proofSystem.proofRuns).toMatchObject([{ timeoutSeconds: null }]);
  });

  it('stops the proof after the seconds of the call', async () =>
  {
    const { proofSystem } = await runCheck({ timeoutSeconds: 90 });

    expect(proofSystem.proofRuns).toMatchObject([{ timeoutSeconds: 90 }]);
  });

  it.each([0, 1.5, 2 ** 31, '90'])('refuses %s as the seconds of a call', (timeoutSeconds) =>
  {
    expect(checkTool.inputSchema.safeParse({ timeoutSeconds: timeoutSeconds }).success).toBe(false);
  });
});
