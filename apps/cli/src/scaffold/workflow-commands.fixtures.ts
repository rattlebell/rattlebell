import { WORKFLOW_TEXT } from './workflow.ts';

// A publish of a tag would publish, so a publish stays only as a dry run.
const isPublishWithoutDryRun = (argv: string[]): boolean =>
{
  return argv.includes('publish') && !argv.includes('--dry-run');
};

// The arguments of each bell command of the workflow, in order, that a spec can run.
export const specWorkflowCommands: string[][] = WORKFLOW_TEXT.split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('run: bell '))
  .map((line) => line.slice('run: bell '.length).split(' '))
  .filter((argv) => !isPublishWithoutDryRun(argv));
