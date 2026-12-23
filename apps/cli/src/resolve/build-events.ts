import { z } from 'zod';

import { parseJsonText } from './json-text.ts';

// The schemas read the subset of Bazel's build event protocol, in its JSON form, that the outcome of a check needs. The
// JSON form leaves out each field that holds its default, so a default stands for every field read.

const buildEventFileSchema = z.object({
  uri: z.string().optional(),
  contents: z.base64().optional(),
});

const targetCompletedEventSchema = z.object({
  id: z.object({
    targetCompleted: z.object({ label: z.string() }),
  }),
  // A target Bazel did not build because a target below it failed carries aborted instead.
  completed: z.object({ success: z.boolean().default(false) }).default({ success: false }),
});

const actionCompletedEventSchema = z.object({
  id: z.object({
    actionCompleted: z.object({ label: z.string().default('') }),
  }),
  action: z.object({
    success: z.boolean().default(false),
    type: z.string().default(''),
    exitCode: z.number().int().default(0),
    stderr: buildEventFileSchema.optional(),
    failureDetail: z
      .object({
        spawn: z
          .object({
            code: z.string().default('SPAWN_UNKNOWN'),
            spawnExitCode: z.number().int().default(0),
          })
          .optional(),
      })
      .optional(),
  }),
});

const namedSetOfFilesEventSchema = z.object({
  id: z.object({
    namedSet: z.object({}),
  }),
  namedSetOfFiles: z.object({
    files: z.array(z.object({ name: z.string().default(''), uri: z.string().optional() })).default([]),
  }),
});

type BuildEventFile = z.infer<typeof buildEventFileSchema>;

type ActionCompletedEvent = z.infer<typeof actionCompletedEventSchema>;

type BuildEventStderrFile = {
  kind: 'file';
  // A file:// URI, which the shell reads.
  uri: string;
};

type BuildEventStderrContents = {
  kind: 'contents';
  text: string;
};

export type BuildEventStderr = BuildEventStderrFile | BuildEventStderrContents;

export type BuildEventFailedAction = {
  // The package of the label of the action in the main repository, which names the crate of the project the action
  // belongs to: the rules of Rattle name actions under targets of their own, such as //name:name.tests. Null for an
  // action of another repository, such as the library of Rattle.
  packageName: string | null;
  // The mnemonic of the action, such as RattleTheorem.
  mnemonic: string;
  // The code of the failure of the spawn, such as NON_ZERO_EXIT; null when the action carries no detail of a spawn.
  spawnCode: string | null;
  // The exit code of the program the action ran, from the detail of its spawn; the exit code of the action itself where
  // no detail carries one.
  exitCode: number;
  stderr: BuildEventStderr | null;
};

export type BuildEventSummary = {
  // The labels of the targets of the main repository that Bazel built, each as //package:name.
  builtLabels: string[];
  // The failed actions of every repository, in the order Bazel reported them.
  failedActions: BuildEventFailedAction[];
  // The file:// URI of each bodies file Bazel built, by its name in the events, such as name/name.rtb.
  bodiesFileUris: Record<string, string>;
};

// The file of a built library that holds the bodies of its functions and names the declarations nothing proves.
const BODIES_FILE_EXTENSION = '.rtb';

// A label of the main repository reads //package:name, and Bazel's label syntax admits @@ or @ before it.
const MAIN_REPOSITORY_LABEL_PATTERN = /^@{0,2}(\/\/([^:]*):.*)$/;

type MainRepositoryLabel = {
  label: string;
  packageName: string;
};

const parseMainRepositoryLabel = (label: string): MainRepositoryLabel | null =>
{
  const match = MAIN_REPOSITORY_LABEL_PATTERN.exec(label);

  if (match === null || match[1] === undefined || match[2] === undefined)
  {
    return null;
  }

  return { label: match[1], packageName: match[2] };
};

const decodeBase64Text = (base64: string): string =>
{
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));

  return new TextDecoder().decode(bytes);
};

const toBuildEventStderr = (file: BuildEventFile): BuildEventStderr | null =>
{
  if (file.uri !== undefined)
  {
    return { kind: 'file', uri: file.uri };
  }

  if (file.contents !== undefined)
  {
    return { kind: 'contents', text: decodeBase64Text(file.contents) };
  }

  return null;
};

const getFailedActionExitCode = (event: ActionCompletedEvent): number =>
{
  const spawnExitCode = event.action.failureDetail?.spawn?.spawnExitCode ?? 0;

  return spawnExitCode === 0 ? event.action.exitCode : spawnExitCode;
};

const toBuildEventFailedAction = (event: ActionCompletedEvent): BuildEventFailedAction =>
{
  return {
    packageName: parseMainRepositoryLabel(event.id.actionCompleted.label)?.packageName ?? null,
    mnemonic: event.action.type,
    spawnCode: event.action.failureDetail?.spawn?.code ?? null,
    exitCode: getFailedActionExitCode(event),
    stderr: event.action.stderr === undefined ? null : toBuildEventStderr(event.action.stderr),
  };
};

// The text of a file Bazel wrote by --build_event_json_file: one event per line. A line that is no event the schemas
// read, such as the last line of a run that ended while Bazel wrote it, is skipped.
export const parseBuildEvents = (text: string): BuildEventSummary =>
{
  const events: BuildEventSummary = { builtLabels: [], failedActions: [], bodiesFileUris: {} };

  for (const line of text.split('\n'))
  {
    const json = parseJsonText(line);

    if (json.kind === 'not-json')
    {
      continue;
    }

    const targetCompleted = targetCompletedEventSchema.safeParse(json.value);

    if (targetCompleted.success)
    {
      const mainRepositoryLabel = parseMainRepositoryLabel(targetCompleted.data.id.targetCompleted.label);

      if (targetCompleted.data.completed.success && mainRepositoryLabel !== null)
      {
        events.builtLabels.push(mainRepositoryLabel.label);
      }

      continue;
    }

    const namedSetOfFiles = namedSetOfFilesEventSchema.safeParse(json.value);

    if (namedSetOfFiles.success)
    {
      for (const file of namedSetOfFiles.data.namedSetOfFiles.files)
      {
        if (file.uri !== undefined && file.name.endsWith(BODIES_FILE_EXTENSION))
        {
          events.bodiesFileUris[file.name] = file.uri;
        }
      }

      continue;
    }

    const actionCompleted = actionCompletedEventSchema.safeParse(json.value);

    if (!actionCompleted.success || actionCompleted.data.action.success)
    {
      continue;
    }

    events.failedActions.push(toBuildEventFailedAction(actionCompleted.data));
  }

  return events;
};
