import type { FunctionStrength } from '@rattlebell/contract/strength-command';

import type { ToolProject } from './tool-project.ts';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { strengthWitnessSchema } from '@rattlebell/contract/strength-command';
import { z } from 'zod';

import { findRootSourcePath } from './tool-project.ts';

const entrySchema = z.object({
  crate: z.string(),
  function: z.string().min(1),
  place: z.string(),
  on_purpose: z.string().trim().min(1).nullable(),
  total: z.boolean(),
});
const lineSchema = z.discriminatedUnion('verdict', [
  entrySchema.extend({ verdict: z.literal('fixed'), why: z.null(), witness: z.null() }),
  entrySchema.extend({ verdict: z.literal('loose'), why: z.null(), witness: strengthWitnessSchema }),
  entrySchema.extend({ verdict: z.literal('open'), why: z.string().min(1), witness: z.null() }),
]);

// The tool names a file within the crate and gives a line alone. A crate of a dependency can have the very same file.
export const readStrengthEntry = (project: ToolProject, line: string): FunctionStrength | null =>
{
  const entry = lineSchema.safeParse(parseJsonText(line)).data;

  if (entry === undefined)
  {
    return null;
  }

  const colon = entry.place.lastIndexOf(':');
  const path = findRootSourcePath(project, entry.crate, entry.place.slice(0, colon));
  const lineText = entry.place.slice(colon + 1);
  const lineNumber = Number(lineText);

  if (path === null || colon < 1 || !/^[1-9]\d*$/u.test(lineText) || !Number.isSafeInteger(lineNumber))
  {
    return null;
  }

  const common = {
    name: entry.function,
    place: { path: path, line: lineNumber, column: 1 },
    total: entry.total,
    markedLoose: entry.on_purpose,
  };

  switch (entry.verdict)
  {
    case 'fixed':
      return { ...common, verdict: entry.verdict };
    case 'loose':
      return { ...common, verdict: entry.verdict, witness: entry.witness };
    case 'open':
      return { ...common, verdict: entry.verdict, reason: entry.why };
  }
};
