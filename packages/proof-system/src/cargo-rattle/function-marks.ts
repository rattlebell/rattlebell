import type { ReadableFunction } from '@rattlebell/contract/capabilities';

import { isIoClause } from '@rattlebell/contract/contracts-document';
import { z } from 'zod';

// A change of what readFunctionIo or isForeignCode answers raises CAPABILITY_READING_RULE_VERSION of the contract.

export const crateLineSchema = z.object({
  reason: z.literal('crate'),
  crate: z.string(),
  marks: z.array(z.string()),
  // Whether its functions may do any IO unless they say otherwise.
  unconfined: z.boolean(),
});

export type CrateLine = z.output<typeof crateLineSchema>;

type MarkedFunctionLine = {
  marks: string[];
  clauses: { name: string | null; }[];
};

// The default of a crate reaches only a function without a clause on its IO. A mark on the function itself holds beside
// such a clause.
export const readFunctionIo = (
  crateLine: Pick<CrateLine, 'unconfined'>,
  line: MarkedFunctionLine,
): ReadableFunction['io'] =>
{
  if (line.marks.includes('unconfined'))
  {
    return 'any';
  }

  if (line.clauses.some(isIoClause))
  {
    return 'contract';
  }

  return crateLine.unconfined ? 'any' : 'none';
};

// The implementations whose body, where there is one, stands in the Rattle sources of the package. required: a method a
// trait asks for, whose bodies are functions of their own.
const sourceImplementations = ['written', 'required'];

// A newer tool can know more of them, and a body nobody knows the place of counts as foreign.
export const isForeignCode = (line: { implementation: string; }): boolean =>
{
  return !sourceImplementations.includes(line.implementation);
};
