import type { TypeUse } from '@rattlebell/contract/contracts-document';

export type LinkedPart = {
  text: string;
  // The path of the type of the document this word names; null for every other text.
  typePath: string | null;
};

export type LinkedText = {
  // Together they are the text.
  parts: LinkedPart[];
  // Of the types the uses name and no word of the text does, such as one behind an alias.
  otherTypePaths: string[];
};

export const linkTypes = (params: {
  text: string;
  uses: TypeUse[];
  // Of every type the document declares.
  typePaths: ReadonlySet<string>;
}): LinkedText =>
{
  throw new Error(`Nothing links ${params.uses.length} types yet.`);
};
