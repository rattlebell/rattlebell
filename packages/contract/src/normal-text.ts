import { z } from 'zod';

// A text as a reader typed it, parsed into the one form in which both sides compare it; one that holds nothing in that
// form is refused.
export const buildNormalTextSchema = (params: {
  maxLength: number;
  // Maps a text in the form to itself, since a text passes here in the client and in the registry.
  toNormalForm: (text: string) => string;
}): z.ZodType<string, string> =>
{
  const lengthRefusal = `holds more than ${params.maxLength} characters`;

  return z.string()
    // Before the transform too, since a compatibility character grows to as many as 18 in it.
    .max(params.maxLength, lengthRefusal)
    .transform((text) => params.toNormalForm(text))
    .pipe(z.string().min(1, 'holds nothing to compare').max(params.maxLength, lengthRefusal));
};
