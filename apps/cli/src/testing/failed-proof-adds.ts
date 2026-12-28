import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { checkRunSchema } from '@rattlebell/contract/checks';

import type { AddResult } from '../commands/add.ts';

import { addCommand } from '../commands/add.ts';
import { buildSpecPerson } from './command-context.ts';
import { buildSpecCommandContext } from './dependency-commands.ts';
import { specCompiler } from './package-documents.ts';

export type FailedProofRun = {
  positionals?: string[];
  isUnsafe?: boolean;
  allowsYoung?: boolean;
  // null for a person who ends the input.
  answer?: string | null;
  // Whether nobody can answer, as in CI.
  isUnattended?: boolean;
  // The progress and what belongs to it of the run the registry answers, or the error of the load.
  detail?: Record<string, unknown> | BellError;
  // What happens to the project while the question waits.
  editProject?: () => void;
};

export type FailedProofOutcome = {
  added: BellResult<AddResult>;
  questions: string[];
  detailRequests: unknown[];
};

export const FILE_PATH_VERSION = '@acme/file_path@1.4.0';

export const buildFinishedDetail = (answer: Record<string, unknown>): Record<string, unknown> =>
{
  return {
    progress: 'finished',
    finishedAt: '2026-12-02T00:00:00.000Z',
    dependencies: {},
    answer: answer,
    provenance: null,
    checkerImage: null,
  };
};

const goalsUnprovedDetail = buildFinishedDetail({
  state: 'refused',
  cause: {
    kind: 'goals-unproved',
    goals: [{
      place: { path: 'src/lib.rt', line: 12, column: 5 },
      functionName: 'sum_positive',
      message: 'postcondition might not hold',
    }],
    goalCount: 1,
  },
});

// Runs bell add with --allow-failed-proof, at a terminal whose person types the display name unless a case says else.
export const runFailedProofAdd = async (params: FailedProofRun = {}): Promise<FailedProofOutcome> =>
{
  const context = buildSpecCommandContext();
  const detailRequests: unknown[] = [];
  const detail = params.detail ?? goalsUnprovedDetail;
  const answer = params.answer === undefined ? '@acme/file_path' : params.answer;
  const person = params.isUnattended === true ? null : buildSpecPerson(answer, params.editProject);

  const added = await addCommand.run(
    {
      options: {
        'allow-young': params.allowsYoung ?? false,
        'unsafe': params.isUnsafe ?? false,
        'allow-failed-proof': true,
      },
      positionals: params.positionals ?? [FILE_PATH_VERSION],
    },
    {
      ...context,
      askPerson: person?.askPerson ?? null,
      registry: {
        ...context.registry,
        packages: {
          ...context.registry.packages,
          getCheckRun: (request) =>
          {
            detailRequests.push(request);

            // Only an error carries a code.
            return Promise.resolve(
              'code' in detail
                ? { success: false, error: detail as BellError }
                : {
                  success: true,
                  value: checkRunSchema.parse({
                    name: request.name,
                    version: request.version,
                    compiler: specCompiler,
                    queuedAt: '2026-12-01T00:00:00.000Z',
                    ...detail,
                  }),
                },
            );
          },
        },
      },
    },
  );

  return { added: added, questions: person?.questions ?? [], detailRequests: detailRequests };
};
