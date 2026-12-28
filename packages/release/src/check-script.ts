import { formatWorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

export const readScriptArgument = (scriptPath: string, argumentName: string): string =>
{
  const argument = process.argv[2];

  if (argument === undefined || process.argv.length !== 3)
  {
    throw new Error(`Run it as node ${scriptPath} <${argumentName}>.`);
  }

  return argument;
};

export const reportScriptFailures = (failureLines: string[]): void =>
{
  for (const failureLine of failureLines)
  {
    console.log(formatWorkflowAnnotation({ level: 'error', message: failureLine }));
  }

  process.exitCode = 1;
};
