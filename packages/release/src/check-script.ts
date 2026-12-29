import { formatWorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

type ScriptArguments<TNames extends readonly string[]> = { [TIndex in keyof TNames]: string; };

const hasArgumentPerName = <TNames extends readonly string[]>(
  scriptArguments: readonly string[],
  argumentNames: TNames,
): scriptArguments is ScriptArguments<TNames> =>
{
  return scriptArguments.length === argumentNames.length;
};

export const readScriptArguments = <const TNames extends readonly string[]>(
  scriptPath: string,
  argumentNames: TNames,
): ScriptArguments<TNames> =>
{
  const scriptArguments: readonly string[] = process.argv.slice(2);

  if (!hasArgumentPerName(scriptArguments, argumentNames))
  {
    throw new Error(`Run it as node ${scriptPath} ${argumentNames.map((name) => `<${name}>`).join(' ')}.`);
  }

  return scriptArguments;
};

export const reportScriptFailures = (failureLines: string[]): void =>
{
  for (const failureLine of failureLines)
  {
    console.log(formatWorkflowAnnotation({ level: 'error', message: failureLine }));
  }

  process.exitCode = 1;
};
