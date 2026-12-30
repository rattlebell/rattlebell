import type { DocsCoverage } from '@rattlebell/contract/coverage-command';
import type { Version } from '@rattlebell/contract/versions';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import { describeContractGap, getDocsCoverageExitStatus } from '@rattlebell/contract/coverage-command';

import { formatSarif, isProjectSourcePath } from '../sarif.ts';

export const listCoverageFindings = (result: DocsCoverage) =>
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

  return result.gaps.map((gap) =>
  {
    const { place } = gap;

    return {
      ...describeContractGap(gap),
      level: level,
      place: result.projectFolder !== undefined && isProjectSourcePath(place.path) ? place : null,
    };
  });
};

export const formatCoverageSarif = (result: DocsCoverage, bellVersion: Version): string =>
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
