import { z } from 'zod';

import type { BellError } from '@rattlebell/contract/errors';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { scriptNameSchema } from '@rattlebell/contract/names';

// Set for each script, so a `bell run` in it knows the scripts it runs in, and whether something already sends SIGINT to
// the process group of what that `bell run` starts, so that it does not pass the signal on a second time.
export const RUNNING_SCRIPTS_VARIABLE = 'RATTLEBELL_RUNNING_SCRIPTS';

const runningScriptSchema = z.object({
  projectFolderPath: z.string(),
  name: scriptNameSchema,
  // Whether SIGINT reaches its whole process group, as isStartInterruptShared of toolchain/program-start.ts decides.
  isInterruptShared: z.boolean(),
});

const runningScriptsSchema = z.array(runningScriptSchema);

export type RunningScript = z.infer<typeof runningScriptSchema>;

// The outermost script first. A person may set the variable too, so a text of any other form counts as no script.
export const parseRunningScripts = (text: string | null): RunningScript[] =>
{
  const scripts = runningScriptsSchema.safeParse(parseJsonText(text ?? '[]'));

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
