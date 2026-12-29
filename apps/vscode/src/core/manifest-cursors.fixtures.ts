import type { ManifestCursor, ManifestReading } from './manifest-text.ts';

import { findManifestCursor, readManifestText } from './manifest-text.ts';

type TextAtBar<TCursor> = {
  // Without the bar.
  text: string;
  reading: ManifestReading;
  cursor: TCursor;
};

// The bar stands for the cursor.
export const readTextAtBar = (textWithBar: string): TextAtBar<ManifestCursor | null> =>
{
  const text = textWithBar.replace('|', '');

  return {
    text: text,
    reading: readManifestText(text),
    cursor: findManifestCursor(text, textWithBar.indexOf('|')),
  };
};

export const getCursorAtBar = <TKind extends ManifestCursor['kind']>(
  textWithBar: string,
  kind: TKind,
): Extract<ManifestCursor, { kind: TKind; }> =>
{
  const { cursor } = readTextAtBar(textWithBar);
  const isOfKind = (found: ManifestCursor): found is Extract<ManifestCursor, { kind: TKind; }> =>
  {
    return found.kind === kind;
  };

  if (cursor === null || !isOfKind(cursor))
  {
    throw new Error(`No cursor of the kind ${kind} stands in ${textWithBar}.`);
  }

  return cursor;
};
