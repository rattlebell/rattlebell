import { formatChoices } from './format-choices.ts';

// The languages a package is written in, by the extension of the file: Rattle for its code, AnTT for its logic. A .rs file
// holds code alone, so the words that start a contract in a .rt file are ordinary names there.
const sourceLanguagesByExtension = {
  '.rt': 'rattle',
  '.rs': 'rattle',
  '.antt': 'antt',
} as const;

export type SourceExtension = keyof typeof sourceLanguagesByExtension;

export type SourceLanguage = (typeof sourceLanguagesByExtension)[SourceExtension];

const isSourceExtension = (extension: string): extension is SourceExtension =>
{
  return Object.hasOwn(sourceLanguagesByExtension, extension);
};

export const sourceExtensions = Object.keys(sourceLanguagesByExtension).filter(isSourceExtension);

// Such as ".rt, .rs, or .antt".
export const sourceExtensionChoices = formatChoices(sourceExtensions);

// Null for a file of another kind, such as a text for a person.
export const findSourceExtension = (path: string): SourceExtension | null =>
{
  return sourceExtensions.find((extension) => path.endsWith(extension)) ?? null;
};

// Null for the same files.
export const findSourceLanguage = (path: string): SourceLanguage | null =>
{
  const extension = findSourceExtension(path);

  return extension === null ? null : sourceLanguagesByExtension[extension];
};
