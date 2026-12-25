import type { z } from 'zod';

type CommandOutputParsed<TDocument> = {
  kind: 'parsed';
  document: TDocument;
};

type CommandOutputUnreadable = {
  kind: 'unreadable';
  reason: string;
};

export type CommandOutput<TDocument> = CommandOutputParsed<TDocument> | CommandOutputUnreadable;

// Reads the one JSON line a bell command writes to stdout under --json.
export const parseCommandOutput = <TDocument>(params: {
  // null for a stdout past the bound of the runner.
  stdoutLines: string[] | null;
  // Names the command in the reason of an unreadable output.
  commandText: string;
  schema: z.ZodType<TDocument>;
}): CommandOutput<TDocument> =>
{
  if (params.stdoutLines === null)
  {
    return { kind: 'unreadable', reason: `${params.commandText} wrote more to stdout than the runner reads` };
  }

  const [line] = params.stdoutLines;

  if (line === undefined || params.stdoutLines.length !== 1)
  {
    return {
      kind: 'unreadable',
      reason: `${params.commandText} wrote ${params.stdoutLines.length} lines to stdout, not one`,
    };
  }

  let json: unknown;

  try
  {
    json = JSON.parse(line);
  }
  catch
  {
    return { kind: 'unreadable', reason: `the stdout line of ${params.commandText} is not JSON` };
  }

  const document = params.schema.safeParse(json);

  if (!document.success)
  {
    return {
      kind: 'unreadable',
      reason: `the stdout line of ${params.commandText} is not the JSON of ${params.commandText}`,
    };
  }

  return { kind: 'parsed', document: document.data };
};
