import { z } from 'zod';

// A positive integer up to the maximum, such as a number in a URL. Each number has one text, so 007 and 7e0 are refused.
export const buildPositiveIntegerTextSchema = (maximum: number): z.ZodType<number, string> =>
{
  return z
    .string()
    .regex(/^[1-9][0-9]*$/u)
    .transform((text) => Number(text))
    .pipe(z.number().int().max(maximum));
};
