import { appendFile } from 'node:fs/promises';

import { formatWorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

export const readReleaseTagArgument = (scriptPath: string): string =>
{
  const tag = process.argv[2];

  if (tag === undefined || process.argv.length !== 3)
  {
    throw new Error(`Run it as node ${scriptPath} <tag>.`);
  }

  return tag;
};

type ReleaseTagCheckReportReleasable = {
  isReleasable: true;
  // The output of the workflow step, written as name=value to the file GITHUB_OUTPUT names.
  stepOutput: { name: string; value: string; };
};

type ReleaseTagCheckReportRefused = {
  isReleasable: false;
  failureLines: string[];
};

export type ReleaseTagCheckReport = ReleaseTagCheckReportReleasable | ReleaseTagCheckReportRefused;

export const reportReleaseTagCheck = async (report: ReleaseTagCheckReport): Promise<void> =>
{
  if (!report.isReleasable)
  {
    for (const failureLine of report.failureLines)
    {
      console.log(formatWorkflowAnnotation('error', failureLine));
    }

    process.exitCode = 1;

    return;
  }

  const outputPath = process.env['GITHUB_OUTPUT'];

  if (outputPath === undefined)
  {
    throw new Error('GITHUB_OUTPUT names no file for the step output.');
  }

  await appendFile(outputPath, `${report.stepOutput.name}=${report.stepOutput.value}\n`);
};
