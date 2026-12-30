import type { SourcePlace } from '@rattlebell/contract/checks';
import type { CommandError } from '@rattlebell/contract/command-json';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import { join } from 'node:path';

import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { formatSourcePlace, splitForeignLines } from '../resolve/answer-text.ts';

export const buildSourceAnnotation = (params: {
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

// Keep project errors first in the limited space of a step. Each group stays in compiler order.
export const listSourceErrorAnnotations = (error: CommandError): WorkflowAnnotation[] =>
{
  const { rejectedSources } = error;

  if (error.code !== 'build-failed' || rejectedSources === undefined)
  {
    return [];
  }

  const project: WorkflowAnnotation[] = [];
  const dependencies: WorkflowAnnotation[] = [];

  for (const finding of rejectedSources.errors)
  {
    const isLocal = finding.crateName === rejectedSources.projectName;
    const annotations = isLocal ? project : dependencies;

    annotations.push(buildSourceAnnotation({
      title: `Rejected source in ${formatPackageDisplayName(finding.crateName)}`,
      message: finding.message,
      place: finding.place,
      projectFolder: isLocal ? rejectedSources.projectFolder : null,
    }));
  }

  return [...project, ...dependencies];
};
