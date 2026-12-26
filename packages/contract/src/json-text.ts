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
