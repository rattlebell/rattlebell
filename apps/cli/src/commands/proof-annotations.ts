import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { buildSourceAnnotation } from '../lib/source-annotations.ts';

const listPackageAnnotations = (crate: CrateAnswer, projectFolder: string | null): WorkflowAnnotation[] =>
{
  const { answer } = crate;

  if (answer.state !== 'refused')
  {
    return [];
  }

  const name = formatPackageVersionDisplayName(crate.name, crate.version);
  const { cause } = answer;

  switch (cause.kind)
  {
    case 'goals-unproved':
      return cause.goals.map((goal) =>
      {
        const owner = projectFolder === null ? ` (${name})` : '';

        return buildSourceAnnotation({
          title: `Open goal in ${goal.functionName}${owner}`,
          message: goal.message,
          place: goal.place,
          projectFolder: projectFolder,
        });
      });
    case 'source-rejected':
      return [buildSourceAnnotation({
        title: `Rejected source in ${name}`,
        message: cause.message,
        place: cause.place,
        projectFolder: projectFolder,
      })];
    case 'dependency-refused':
      // The dependency already gives the cause.
      return [];
  }
};

// The project stands last in the proof. Put its findings first in the limited space of a step.
export const listProofAnnotations = (
  result: { packages: CrateAnswer[]; projectFolder: string; },
): WorkflowAnnotation[] =>
{
  const project = result.packages.at(-1);

  if (project === undefined)
  {
    return [];
  }

  return [
    ...listPackageAnnotations(project, result.projectFolder),
    ...result.packages.slice(0, -1).flatMap((crate) => listPackageAnnotations(crate, null)),
  ];
};
