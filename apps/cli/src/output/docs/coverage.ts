import type { Version } from '@rattlebell/contract/versions';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import type { DocsCoverage } from '../../resolve/docs/page.ts';

import { getDocsCoverageExitStatus } from '../../resolve/docs/page.ts';
import { formatSarif, isProjectSourcePath } from '../sarif.ts';

export type CoverageResult = DocsCoverage & {
  // Only for the project itself. A dependency can declare functions in a file with the same name.
  projectFolder?: string;
  sarifFile?: string;
};

export const listCoverageFindings = (result: CoverageResult) =>
{
  const level: WorkflowAnnotation['level'] = result.failOnMissing ? 'error' : 'warning';

  if (result.coverage.total === 0 && result.failOnMissing)
  {
    return [{
      ruleId: 'no-public-functions',
      level: level,
      message: 'The selection contains no public functions to check.',
      place: null,
    }];
  }

  return result.gaps.map(({ path, place, reason }) =>
  {
    const incomplete = reason === 'incomplete';

    return {
      ruleId: incomplete ? 'incomplete-contract' : 'missing-contract',
      level: level,
      message: incomplete
        ? `The compiler could not read the whole contract of ${path}.`
        : `${path} has no contract clauses.`,
      place: result.projectFolder !== undefined && isProjectSourcePath(place.path) ? place : null,
    };
  });
};

export const formatCoverageSarif = (result: CoverageResult, bellVersion: Version): string =>
{
  return formatSarif({
    command: 'docs',
    bellVersion: bellVersion,
    findings: listCoverageFindings(result),
    properties: {
      package: result.name,
      version: result.version,
      ...(result.path === null ? {} : { path: result.path }),
      ...result.coverage,
      exitStatus: getDocsCoverageExitStatus(result),
    },
  });
};
