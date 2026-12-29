import type { BellResult } from '@rattlebell/contract/errors';

import { z } from 'zod';

import type { CommandContext } from '../../command.ts';
import type { AnswerFields, AnswerList, AnswerPlan } from './answer.ts';

// What a client tells its person before a call; the names are those of the protocol.
type ToolAnnotations = {
  readOnlyHint: boolean;
  // Whether it can replace what stands, for a tool that writes.
  destructiveHint: boolean;
  // Whether it asks the registry or loads something from the network.
  openWorldHint: boolean;
};

// What the server reads of every input.
export type ToolInput = {
  folder?: string | undefined;
  start?: number | undefined;
};

// A tool with its types erased, so one list holds all of them.
export type Tool = {
  name: string;
  title: string;
  description: string;
  annotations: ToolAnnotations;
  // It takes the keys of the tool alone and refuses a call with any other.
  inputSchema: z.ZodType<ToolInput>;
  // Whether a call waits until no other one runs, as each call that starts the compiler or writes does.
  takesTurn: boolean;
  plan: AnswerPlan;
  // The context is that of the folder the call names.
  run: (input: ToolInput, context: CommandContext) => Promise<BellResult<AnswerFields>>;
};

type FieldNames<TFields> = TFields extends unknown ? Extract<keyof TFields, string> : never;

type ListOfKnownFields<TResult> = {
  [TKey in FieldNames<TResult>]: TResult[TKey] extends (infer TEntry)[]
    ? Omit<AnswerList, 'key' | 'trustedKeys'> & { key: TKey; trustedKeys: FieldNames<TEntry>[]; }
    : never;
}[FieldNames<TResult>];

// Any list for a result of unknown fields: the compiler first checks a plan before it read run, whose result then has
// the type AnswerFields, and holds the plan against the fields of the result after that.
type ListOf<TResult> = string extends keyof TResult ? AnswerList : ListOfKnownFields<TResult>;

// The plan of a tool, whose keys are fields of its result.
type ToolPlan<TResult> = {
  trustedKeys: FieldNames<TResult>[];
  list: ListOf<TResult> | null;
  wholeHint: string;
};

const folderSchema = z.string().optional().describe(
  'The folder of the project, absolute or relative to the folder of the server, which has to hold it. Leave it out for the project of that folder.',
);

const startSchema = z.int().min(0).optional().describe(
  'The number of entries to skip, 0 at first. leftOut of an answer names the next one as nextStart.',
);

// Adds to the fields of a tool those of every tool, and closes the schema, so an input holds nothing a tool does not name.
export const defineTool = <TFields extends z.ZodRawShape, TResult extends AnswerFields>(definition: {
  name: string;
  title: string;
  description: string;
  annotations: ToolAnnotations;
  input: TFields;
  takesTurn: boolean;
  // The result of run alone decides its type.
  plan: ToolPlan<NoInfer<TResult>>;
  run: (input: z.output<z.ZodObject<TFields>>, context: CommandContext) => Promise<BellResult<TResult>>;
}): Tool =>
{
  const fields: Record<string, z.core.$ZodType> = { ...definition.input, folder: folderSchema };

  if (definition.plan.list !== null)
  {
    fields['start'] = startSchema;
  }

  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    annotations: definition.annotations,
    inputSchema: z.strictObject(fields),
    takesTurn: definition.takesTurn,
    plan: definition.plan,
    // The server parsed the input with inputSchema, which holds the fields of definition.input.
    run: (input, context) => definition.run(input as z.output<z.ZodObject<TFields>>, context),
  };
};
