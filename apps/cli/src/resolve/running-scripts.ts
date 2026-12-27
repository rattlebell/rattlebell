import { z } from 'zod';

import type { BellError } from '@rattlebell/contract/errors';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { scriptNameSchema } from '@rattlebell/contract/names';

import { parseJsonText } from './json-text.ts';

// Set for each script, so a `bell run` in it knows the scripts it runs in.
export const RUNNING_SCRIPTS_VARIABLE = 'RATTLEBELL_RUNNING_SCRIPTS';

const runningScriptSchema = z.object({
  projectFolderPath: z.string(),
  name: scriptNameSchema,
});

const runningScriptsSchema = z.array(runningScriptSchema);

export type RunningScript = z.infer<typeof runningScriptSchema>;

// The outermost script first. A person may set the variable too, so a text of any other form counts as no script.
export const parseRunningScripts = (text: string | null): RunningScript[] =>
{
  const json = parseJsonText(text ?? '[]');

  if (json.kind === 'not-json')
  {
    return [];
  }

  const scripts = runningScriptsSchema.safeParse(json.value);

  return scripts.success ? scripts.data : [];
};

export const formatRunningScripts = (scripts: RunningScript[]): string =>
{
  return JSON.stringify(scripts);
};

// The error of a script that runs already and would start itself again, null for any other one.
export const findScriptChainError = (running: RunningScript[], next: RunningScript): BellError | null =>
{
  const startIndex = running.findIndex((script) =>
  {
    return script.name === next.name && script.projectFolderPath === next.projectFolderPath;
  });
  const callingScript = running.at(-1);

  if (startIndex === -1 || callingScript === undefined)
  {
    return null;
  }

  const chainText = [...running.slice(startIndex), next].map((script) => script.name).join(' → ');

  return {
    code: 'invalid-request',
    message: `The script ${next.name} starts itself again: ${chainText}.`,
    fix:
      `Change the script ${callingScript.name} in ${MANIFEST_FILE_NAME}, so that it does not run \`bell run ${next.name}\`. Where it means the program ${next.name} of the project, let it run \`bell run --bin ${next.name}\`.`,
  };
};
