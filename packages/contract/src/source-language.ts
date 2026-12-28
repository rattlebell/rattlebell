// The languages a package is written in, by the extension of the file: Rattle for its code, AnTT for its logic.
const sourceLanguagesByExtension = {
  '.rt': 'rattle',
  '.rs': 'rattle',
  '.antt': 'antt',
} as const;

export type SourceLanguage = (typeof sourceLanguagesByExtension)[keyof typeof sourceLanguagesByExtension];

export const sourceExtensions = Object.keys(sourceLanguagesByExtension);

// Such as ".rt, .rs, or .antt".
export const sourceExtensionChoices = new Intl.ListFormat('en', { style: 'long', type: 'disjunction' }).format(
  sourceExtensions,
);

// Null for a file of another kind, such as a text for a person.
export const findSourceLanguage = (path: string): SourceLanguage | null =>
{
  const entry = Object.entries(sourceLanguagesByExtension).find(([extension]) => path.endsWith(extension));

  return entry === undefined ? null : entry[1];
};
