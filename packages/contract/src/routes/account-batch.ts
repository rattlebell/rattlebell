import { z } from 'zod';

import { bellErrorSchema } from '../errors.ts';
import { ACCOUNT_BATCH_MAX_COUNT } from '../limits.ts';

// The items one submit changes for an account, each of them once.
export const buildAccountBatchSchema = <TItem extends z.ZodType<string, string>>(itemSchema: TItem) =>
{
  return z
    .array(itemSchema)
    .min(1)
    .max(ACCOUNT_BATCH_MAX_COUNT)
    .refine((items) => new Set(items).size === items.length, 'names an entry twice');
};

// One result per item, in the order of the request, so one refusal hides no success. itemShape names the item in both
// outcomes, and addedShape holds what the add brought.
export const buildAccountBatchResultsSchema = <
  TItemShape extends z.ZodRawShape,
  TAddedShape extends z.ZodRawShape,
>(params: {
  itemShape: TItemShape;
  addedShape: TAddedShape;
}) =>
{
  return z.array(z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('added'), ...params.itemShape, ...params.addedShape }),
    z.object({ outcome: z.literal('refused'), ...params.itemShape, error: bellErrorSchema }),
  ]));
};
