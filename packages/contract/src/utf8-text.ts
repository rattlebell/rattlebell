export const decodeUtf8Text = (bytes: Uint8Array): string | null =>
{
  try
  {
    // ignoreBOM keeps a byte order mark in the text; without it the decoder strips one.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  }
  catch
  {
    return null;
  }
};
