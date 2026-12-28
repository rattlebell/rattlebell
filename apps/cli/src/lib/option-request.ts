import type { CommandName } from '@rattlebell/contract/commands';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { VERSION_NOTICE_MESSAGE_MAX_LENGTH } from '@rattlebell/contract/limits';

type CommandCall = {
  commandName: CommandName;
  // A whole call that passes.
  example: string;
};

type RequiredOption<TName extends string> = {
  name: TName;
  // null when the call leaves the option out.
  text: string | null;
  // What the option does for its readers, such as `tells each user of the version why it is yanked`.
  purpose: string;
};

// The input of the schema, where a required option may still be absent: parseOptionRequest refuses its absence first.
type RequestFields<TInput, TRequired extends PropertyKey> =
  & Omit<TInput, TRequired>
  & { [TName in keyof TInput & TRequired]?: TInput[TName] | null; };

const buildCallError = (call: CommandCall, fault: string): BellError =>
{
  return {
    code: 'invalid-request',
    message: `bell ${call.commandName} ${fault}.`,
    fix: `Run it as \`${commandCatalogue[call.commandName].usage}\`, for instance \`${call.example}\`.`,
  };
};

// The issue message ends the sentence, such as `holds no visible character`.
export const buildOptionError = (params: { option: string; issueMessage: string; fix: string; }): BellError =>
{
  return {
    code: 'invalid-request',
    message: `The option --${params.option} ${params.issueMessage}.`,
    fix: params.fix,
  };
};

// For an option that versionNoticeMessageSchema of the contract holds.
export const formatNoticeTextFix = (option: string): string =>
{
  return `Write the ${option} as one line of visible text with at most ${VERSION_NOTICE_MESSAGE_MAX_LENGTH} characters, then run the command again.`;
};

// Parses the request of a route from the arguments of a call. Each issue message of the contract ends a sentence that
// starts with the refused option, or with the call as a whole where the issue names no field.
export const parseOptionRequest = <
  TSchema extends z.ZodType<unknown, object>,
  TRequired extends keyof z.input<TSchema> & string = never,
>(
  params: CommandCall & {
    // The first one left out is named before any other fault.
    requiredOptions: RequiredOption<TRequired>[];
    fields: BellResult<RequestFields<z.input<TSchema>, TRequired>>;
    schema: TSchema;
    // By the field an option of the same name fills. Every other field is parsed before, so its refusal is a bug.
    optionFixes: Record<string, string>;
  },
): BellResult<z.output<TSchema>> =>
{
  const missing = params.requiredOptions.find((option) => option.text === null);

  if (missing !== undefined)
  {
    return {
      success: false,
      error: buildCallError(params, `needs the option --${missing.name}, which ${missing.purpose}`),
    };
  }

  if (!params.fields.success)
  {
    return params.fields;
  }

  const request = params.schema.safeParse(params.fields.value);

  if (request.success)
  {
    return { success: true, value: request.data };
  }

  const issue = request.error.issues[0];

  if (issue?.path.length === 0)
  {
    return { success: false, error: buildCallError(params, issue.message) };
  }

  const option = String(issue?.path[0]);
  const fix = params.optionFixes[option];

  if (issue === undefined || fix === undefined)
  {
    throw new Error(`The route refused a parsed field of the request: ${request.error.message}`);
  }

  return { success: false, error: buildOptionError({ option: option, issueMessage: issue.message, fix: fix }) };
};
