import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { z } from 'zod';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { VERSION_NOTICE_MESSAGE_MAX_LENGTH } from '@rattlebell/contract/limits';

type VersionNoticeCommand = {
  commandName: 'yank' | 'deprecate';
  // What the message does for its readers, such as `tells each user of the version why it is yanked`.
  messagePurpose: string;
  // A whole call with a message.
  example: string;
};

const buildMissingMessageError = (params: VersionNoticeCommand): BellError =>
{
  return {
    code: 'invalid-request',
    message: `bell ${params.commandName} needs the option --message, which ${params.messagePurpose}.`,
    fix: `Run it as \`${commandCatalogue[params.commandName].usage}\`, for instance \`${params.example}\`.`,
  };
};

// The fields of a request that an option of the same name fills.
const optionFixes = new Map<PropertyKey | undefined, string>([
  [
    'message',
    `Write the message as one line of visible text with at most ${VERSION_NOTICE_MESSAGE_MAX_LENGTH} characters, then run the command again.`,
  ],
  [
    'successor',
    'Name another package after --successor, or leave the option out when no package takes its place, then run the command again.',
  ],
]);

// The fields hold a parsed name and a parsed version or range, so only the text of an option can fail the schema. Each
// issue message of the contract ends a sentence that starts with that option.
export const parseVersionNoticeRequest = <TSchema extends z.ZodType<unknown, { message: string; }>>(
  params: VersionNoticeCommand & {
    schema: TSchema;
    // null when the call holds no --message.
    message: string | null;
    // The parsed fields beside the message.
    fields: BellResult<Omit<z.input<TSchema>, 'message'>>;
  },
): BellResult<z.output<TSchema>> =>
{
  if (params.message === null)
  {
    return { success: false, error: buildMissingMessageError(params) };
  }

  if (!params.fields.success)
  {
    return params.fields;
  }

  const request = params.schema.safeParse({ ...params.fields.value, message: params.message });

  if (request.success)
  {
    return { success: true, value: request.data };
  }

  const issue = request.error.issues[0];
  const option = issue?.path[0];
  const fix = optionFixes.get(option);

  if (issue === undefined || fix === undefined)
  {
    throw new Error(`The route refused a parsed field of the request: ${request.error.message}`);
  }

  return {
    success: false,
    error: { code: 'invalid-request', message: `The option --${String(option)} ${issue.message}.`, fix: fix },
  };
};
