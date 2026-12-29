// undefined for a text that is no JSON, which no schema of a document takes.
export const parseJsonText = (text: string): unknown =>
{
  try
  {
    return JSON.parse(text);
  }
  catch
  {
    return undefined;
  }
};

// The size of the value as JSON without white space, in UTF-8 bytes, by which a bound on a document measures it.
export const getJsonByteCount = (value: unknown): number =>
{
  return new TextEncoder().encode(JSON.stringify(value)).length;
};
