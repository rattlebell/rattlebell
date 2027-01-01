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

export const isJsonObject = (value: unknown): value is Record<string, unknown> =>
{
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

// The size of the value as JSON without white space, in UTF-8 bytes, by which a bound on a document measures it.
export const getJsonByteCount = (value: unknown): number =>
{
  return new TextEncoder().encode(JSON.stringify(value)).length;
};

// The first entries, as many as a JSON array holds within the bound.
export const listFittingEntries = <TEntry>(entries: TEntry[], maxBytes: number): TEntry[] =>
{
  let entriesBytes = 0;
  const overflowIndex = entries.findIndex((entry) =>
  {
    // The comma after it counts too.
    entriesBytes += getJsonByteCount(entry) + 1;

    return entriesBytes > maxBytes;
  });

  return overflowIndex === -1 ? entries : entries.slice(0, overflowIndex);
};
