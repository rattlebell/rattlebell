import { appendFile } from 'node:fs/promises';

import { reportScriptFailures } from './check-script.ts';

type ReleaseTagCheckReportReleasable = {
  isReleasable: true;
  // The outputs of the workflow step by their names, each written as name=value to the file GITHUB_OUTPUT names.
  stepOutputs: Record<string, string>;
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
    reportScriptFailures(report.failureLines);

    return;
  }

  const outputPath = process.env['GITHUB_OUTPUT'];

  if (outputPath === undefined)
  {
    throw new Error('GITHUB_OUTPUT names no file for the step outputs.');
  }

  const outputLines = Object.entries(report.stepOutputs).map(([name, value]) => `${name}=${value}\n`);

  await appendFile(outputPath, outputLines.join(''));
};
