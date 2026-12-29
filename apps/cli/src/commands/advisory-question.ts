import type { Advisory } from '@rattlebell/contract/advisories';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { advisoriesRoutes } from '@rattlebell/contract/routes/advisories';
import type { Version } from '@rattlebell/contract/versions';
import type { z } from 'zod';

import { toVersionNoticeLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { AskPerson, PersonQuestion } from '../command.ts';
import type { Block } from '../output/blocks.ts';

import { formatReachedVersions } from '../lib/reached-versions.ts';
import { buildAdvisoryFieldBlocks } from '../output/advisory-text.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { confirmStep, isYesAnswer } from './unconfirmed-step.ts';

export type AdvisoryFiling = z.output<typeof advisoriesRoutes.fileAdvisory.request>;

type FilingToConfirm = {
  filing: AdvisoryFiling;
  reachedVersions: Version[];
  // Every advisory of the package, the withdrawn ones included.
  advisories: Advisory[];
};

// A person sees here that the weakness has an advisory already.
const listStandingBlocks = (name: PackageName, advisories: Advisory[]): Block[] =>
{
  const standing = advisories.filter((advisory) => advisory.withdrawnAt === null);

  if (standing.length === 0)
  {
    return [];
  }

  const table: Block = {
    kind: 'table',
    header: null,
    rows: standing.map((advisory) => [advisory.id, toVersionNoticeLine(advisory.summary)]),
  };

  return [{ kind: 'section', title: `Advisories ${formatPackageDisplayName(name)} has already`, body: [table] }];
};

const buildFilingQuestion = (params: FilingToConfirm): PersonQuestion =>
{
  const reachedText = formatReachedVersions({ name: params.filing.name, versions: params.reachedVersions });

  return {
    blocks: [
      buildStatus({
        state: 'attention',
        title: `This advisory for ${formatPackageDisplayName(params.filing.name)} will be public`,
        body: [
          ...buildAdvisoryFieldBlocks(params.filing),
          ...listStandingBlocks(params.filing.name, params.advisories),
          buildNote(
            `It reaches ${reachedText}.`,
            'Everyone can read it at once. It can be withdrawn, but not deleted.',
          ),
        ],
      }),
    ],
    question: 'File it? [y/N]',
  };
};

export const confirmFiling = (
  params: FilingToConfirm & { askPerson: AskPerson | null; },
): Promise<BellResult<null>> =>
{
  return confirmStep({
    askPerson: params.askPerson,
    question: buildFilingQuestion(params),
    isConfirming: isYesAnswer,
    expectedAnswer: 'yes',
    step: `the advisory for ${formatPackageDisplayName(params.filing.name)}`,
    confirmation: 'Run the command again at a terminal and answer the question with y, or add --yes to it in a script.',
  });
};
