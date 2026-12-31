import { z } from 'zod';

// zod keeps an issue for each faulty entry and spreads them all into one call, so a hostile document of many entries
// overflows the stack. The count therefore comes before the parse of any entry. It aborts, since zod would else hand
// the entries to a refinement of the object around them as if they were parsed.

export const buildBoundedListSchema = <TList extends z.ZodType<unknown, unknown[]>>(
  maxCount: number,
  listSchema: TList,
): z.ZodType<z.output<TList>, unknown[]> =>
{
  return z.array(z.unknown()).max(maxCount, { abort: true }).pipe(listSchema);
};

export const buildBoundedRecordSchema = <TRecord extends z.ZodType<unknown, Record<string, unknown>>>(
  maxCount: number,
  recordSchema: TRecord,
): z.ZodType<z.output<TRecord>, Record<string, unknown>> =>
{
  return z.record(z.string(), z.unknown())
    .refine((record) => Object.keys(record).length <= maxCount, {
      message: `holds more than ${maxCount} entries`,
      abort: true,
    })
    .pipe(recordSchema);
};
