import type { SourcePlace } from '@rattlebell/contract/checks';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import { join } from 'node:path';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { formatSourcePlace, splitForeignLines } from '../resolve/answer-text.ts';

const buildAnnotation = (params: {
  title: string;
  message: string;
  place: SourcePlace | null;
  projectFolder: string | null;
}): WorkflowAnnotation =>
{
  const { place, projectFolder } = params;
  const message = splitForeignLines(cutMessage(params.message)).join('\n');
  const annotation: WorkflowAnnotation = { level: 'error', title: toOneLine(params.title), message: message };

  if (place !== null)
  {
    if (projectFolder === null)
    {
      // A dependency can have a source at the same path as one in this checkout.
      annotation.message = `${formatSourcePlace(place)}: ${message}`;
    }
    else
    {
      annotation.place = { filePath: join(projectFolder, place.path), line: place.line, column: place.column };
    }
  }

  return annotation;
};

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

        return buildAnnotation({
          title: `Open goal in ${goal.functionName}${owner}`,
          message: goal.message,
          place: goal.place,
          projectFolder: projectFolder,
        });
      });
    case 'source-rejected':
      return [buildAnnotation({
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
